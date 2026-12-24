// thread が作業の区切りを報告する: status.json と、詳細の写し（reports/<時刻>-<status>.md）に残し、報告の印（report-current。
// lib/report-mark.ts の setCurrentReport）を置いて、coordinator に知らせる。thread が呼ぶ。
// 作業中に送られた続きの依頼がまだ会話の記録に渡っていなければ、印とラベルは置かない（markReport）。
// 入口は拡張子の無い report（launch_thread が書く許可の規則 Bash(<bin>/report *) がパスを名前で指すため）で、import されたら動く。
//
// usage: report <done|blocked|needs-you|waiting> <要約> [--within <分>] [--detail-file <Markdown のファイル>]
//   --within  waiting のときだけ必須。完了見込みまでの分数。過ぎても次の報告が無いと、watch が coordinator に知らせる
//   --detail-file  done のときは必須。見出し「確認した根拠」「前提との食い違い」の欄が要る
// 終了コード: 記録して送った・coordinator が動いていないので記録だけした 0、受け付けなかった 1、
//   記録したが coordinator に送れなかった 3（送り直しは見張りが行う。thread が打ち直す必要は無い）
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isClaudeWith, sendKeepingDraft } from "../lib/claude-terminal.ts";
import { useClaudeConfigOf } from "../lib/claude-config.ts";
import { localHourMinute, utcStamp } from "../lib/clock.ts";
import { coordinatorSessionOf, formatTokens, handoffProposalDue, handoffProposalLine, markHandoffProposed } from "../lib/handoff-proposal.ts";
import { hostGet, hostSelf } from "../lib/host.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { isFile, readProjectConfig } from "../lib/project-config.ts";
import {
  appendKeptLine,
  clearCurrentReport,
  firstLineOf,
  INPUT_SIZE_FILE,
  markUnlessInput,
  setCurrentReport,
  showReportOrWarn,
  writeLine,
} from "../lib/report-mark.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { contextTokensOf, humanInputAfter, transcriptOf } from "../lib/transcript.ts";

// close-question・resend-reports を呼ぶ。本体の .ts の場所から決める
const MOD_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

// waiting でない報告（作業の区切り）を coordinator に送るとき、coordinator の context がこれ以上なら、報告を伝えた後に引き継ぎを
// 提案させる添え書きを付ける。同じ会話で提案を重ねない決まりは、見張り（bin/watch）の知らせと共有する（lib/handoff-proposal.ts）
const HANDOFF_PROPOSE_MIN_TOKENS = 200000;

// done の詳細に必ず置く欄の見出し。prompts/thread.md と prompts/coordinator.md の欄の名前とそろえる
const DONE_SECTIONS = ["確認した根拠", "前提との食い違い"];
// 1 つ目の欄の、名前を改める前の見出し。改める前の指示で起動した thread（system prompt は起動時のまま。再開しても変わらない）は
// この名前で書くので、移行の間は 1 つ目の欄として受け付ける。断る文の雛形は新しい名前だけを出す
const OLD_EVIDENCE_SECTION = "確かめた根拠";

// 印を置かなかった報告を残すファイル。前提（入力の hook は、その入力が会話の記録に書かれる前に動く）が Claude Code の版で崩れると、
// すべての報告で印が付かなくなるので、気づけるよう thread のフォルダに残す。thread には出さない（出すと thread が報告を打ち直す）
const UNMARKED_LOG = "report-unmarked.log";
const UNMARKED_KEPT = 50;

type Status = "done" | "blocked" | "needs-you" | "waiting";
type Args = { status: Status; summary: string; detailFile: string; within: string };

function usage(): never {
  // 前の bash の版の $0 と同じく、呼ばれた入口のパスを出す
  const self = process.argv[1];
  console.error(`usage: ${self} <done|blocked|needs-you|waiting> <要約> [--within <分>] [--detail-file <Markdown のファイル>]`);
  console.error("  --within は waiting のときだけ必須（完了見込みまでの分数）");
  console.error("  --detail-file は done のときは必須（見出し「確認した根拠」「前提との食い違い」の欄が要る）");
  process.exit(1);
}

function reject(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseArgs(args: string[]): Args {
  if (args.length < 2) usage();
  const [status, summary] = args;
  let detailFile = "";
  let within = "";
  for (let i = 2; i < args.length; i += 2) {
    if (i + 1 >= args.length) usage();
    if (args[i] === "--detail-file") detailFile = args[i + 1];
    else if (args[i] === "--within") within = args[i + 1];
    else usage();
  }
  if (status !== "done" && status !== "blocked" && status !== "needs-you" && status !== "waiting") usage();
  if (summary === "") usage();
  // 見込みは waiting にだけ付け、waiting には必ず付ける。既定の時間で補うと、thread の見込みと無関係な時刻で知らせることになる
  if (status === "waiting" ? !/^[1-9][0-9]*$/.test(within) : within !== "") usage();
  if (detailFile !== "" && !isFile(detailFile)) reject(`detail のファイルがありません: ${detailFile}`);
  return { status, summary, detailFile, within };
}

// その見出し（どの段でもよく、後ろに補足があってもよい）があり、次の同じ段か上の段の見出しまでに空でない行があるか。
// 前の bash の版（awk）と同じ規則: 見出しは「#」の並びの後に空白かタブが続く行、見出しの名前は前の空白とタブを除いて比べる
function hasSection(markdown: string, want: string): boolean {
  let found = false;
  let body = false;
  let inside = false;
  let insideLevel = 0;
  for (const line of markdown.split("\n")) {
    const heading = /^(#+)[ \t]/.exec(line);
    if (heading !== null) {
      const level = heading[1].length;
      const title = line.slice(level).replace(/^[ \t]+/, "");
      if (inside && level <= insideLevel) inside = false;
      if (title.startsWith(want)) {
        found = true;
        inside = true;
        insideLevel = level;
        continue;
      }
    }
    if (inside && /[^ \t]/.test(line)) body = true;
  }
  return found && body;
}

// done は、完了条件を確かめた方法と brief の前提との食い違いを、詳細の欄で必ず渡させる。
// prompt の指示だけでは読み飛ばされる（haiku-skips-startup-reads）ので、ここで断って直させる。
// 断る文に直し方を書くのは、指示の改訂前に起動した thread（system prompt は起動時のまま）にも同じ形で書かせるため
function requireDoneSections(detailFile: string): void {
  let missing: string[];
  if (detailFile === "") {
    missing = DONE_SECTIONS;
    console.error("done の報告には --detail-file で詳細のファイル（report.md）を渡してください。");
  } else {
    const markdown = readFileSync(detailFile, "utf8");
    missing = DONE_SECTIONS.filter(
      (section) =>
        !hasSection(markdown, section) && !(section === DONE_SECTIONS[0] && hasSection(markdown, OLD_EVIDENCE_SECTION)),
    );
  }
  if (missing.length === 0) return;
  console.error(
    [
      `done の報告を受け付けませんでした。詳細のファイルに、次の欄が無いか、見出しの下が空です: ${missing.join("、")}`,
      `次の 2 つの見出しを詳細のファイル（${detailFile || "report.md"}）に書き足し、同じ report をもう一度実行してください（status.json にも coordinator にも、まだ何も送っていません）。`,
      "",
      "## 確認した根拠",
      "（完了条件ごとに、確認した方法。実行したコマンドと結果）",
      "",
      "## 前提との食い違い",
      "（brief の前提と食い違った事実。無ければ「なし」と書く。あれば報告の要約にも 1 文入れる）",
    ].join("\n"),
  );
  process.exit(1);
}

// 送れずに終わった前の報告の記録（status.json）。読めなければ null（前の bash の版と同じく、同じ報告ではないとみなして記録し直す）
function recordedReport(path: string): { status: string; summary: string; detail: string; at: string } | null {
  try {
    const recorded = readProjectConfig(path);
    if (typeof recorded.summary !== "string") return null;
    return {
      status: jqRaw(recorded.status),
      summary: recorded.summary.replaceAll("\n", " "),
      detail: jqRawOrEmpty(recorded.detail),
      at: jqRaw(recorded.at),
    };
  } catch {
    return null;
  }
}

function sameContent(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    // cmp -s と同じく、どちらかを読めなければ違うとみなす
    return false;
  }
}

function main(argv: string[]): number {
  const args = parseArgs(argv);
  if (args.status === "done") requireDoneSections(args.detailFile);

  const ownTerminal = hostSelf();
  if (ownTerminal === null) return 1;
  // thread のフォルダは terminal の起動フォルダから決める。シェルの作業フォルダは thread が移動していることがある
  const own = hostGet(ownTerminal);
  if (!own.ok) return 1;
  const cwd = jqField(JSON.parse(own.json), "cwd");
  if (typeof cwd !== "string" || cwd === "") return 1;
  const dir = cwd;
  if (!isFile(`${dir}/thread.json`) || basename(dirname(dir)) !== "threads") {
    reject(`この terminal は thread ではありません（${dir} に thread.json が無い）`);
  }
  const threadId = basename(dir);
  const projectDir = dirname(dirname(dir));
  // project が Claude の設定フォルダを持つなら、会話の記録などをそこで引き、子のコマンドも同じアカウントで動かす
  useClaudeConfigOf(projectDir);
  const session = jqRawOrEmpty(readProjectConfig(`${dir}/thread.json`).sessionId);

  // 入力の hook が受けた最後の入力が、まだ会話の記録に渡っていないか。作業中に送られた入力は、hook が送った時点で動いて印を消し、
  // 記録には実行中のツールの結果の後ろに渡る。渡る前の報告はその入力より前の作業のもので、続きの依頼が残っている。
  // 大きさのファイルが無い（この判定より前の版の hook が動いた）・会話の記録が読めないときは、前の版と同じく渡っているとみなす
  let unreadableWarned = false;
  // まだ渡っていないとみたときの、見た値（report-unmarked.log の理由に書く）
  let pendingSeen = "";
  const inputPending = (): boolean => {
    if (!isFile(`${dir}/${INPUT_SIZE_FILE}`)) return false;
    // 読む前に消された（再開した）ら、無いのと同じ
    const size = firstLineOf(`${dir}/${INPUT_SIZE_FILE}`);
    if (size === "") return false;
    const transcript = session === "" ? null : transcriptOf(session);
    // 大きさは prompt-submitted が数で書く。数でなければ、記録を読めないときと同じく渡っているとみなして知らせる
    if (transcript !== null && /^[0-9]+$/.test(size)) {
      const found = humanInputAfter(transcript, Number(size));
      if (found === "found") return false;
      if (found === "absent") {
        let transcriptSize: string;
        try {
          transcriptSize = String(statSync(transcript).size);
        } catch {
          transcriptSize = "測れない";
        }
        pendingSeen = `${INPUT_SIZE_FILE} ${size}、会話の記録 ${transcriptSize} バイト（${transcript}）`;
        return true;
      }
    }
    if (!unreadableWarned) {
      console.error(`会話の記録（会話の id: ${session || "thread.json に無い"}）を読めないので、最後の入力が渡った後の報告かを確かめずに報告の印を置きます`);
      unreadableWarned = true;
    }
    return false;
  };
  let unmarked = false;
  const skipMark = (status: string, when: string): void => {
    unmarked = true;
    try {
      appendKeptLine(
        `${dir}/${UNMARKED_LOG}`,
        UNMARKED_KEPT,
        1,
        `${status} の報告の印を${when}に見て置かなかった: 最後の入力の時点の大きさより後ろに人の入力が無い（${pendingSeen}）`,
      );
    } catch {
      // 残せなくても報告は coordinator に届ける。残せなかったことを出すと、thread が報告を打ち直す
    }
  };
  // 報告の印と terminal の写しのラベルを置く。最後の入力がまだ会話の記録に渡っていなければ置かない
  const markReport = (status: string, at: string): void => {
    const outcome = markUnlessInput({
      inputArrived: inputPending,
      place: () => setCurrentReport(dir, status, at),
      unplace: () => clearCurrentReport(dir),
      label: () => showReportOrWarn(ownTerminal, status, at),
      unlabel: () => showReportOrWarn(ownTerminal),
    });
    if (outcome === "input-before") skipMark(status, "置く前");
    else if (outcome === "removed") skipMark(status, "置いた後");
  };

  // 記録したが coordinator に送れなかった報告。resend-reports が送り直す（形はそちらの冒頭）
  const pending = `${dir}/report-pending`;
  const sendFailedNote = (): void => {
    const kept = unmarked ? "status.json・詳細の写し" : "status.json・報告の印・詳細の写し";
    console.error(
      `報告は記録してあります（${kept}）。送れなかった報告は見張りが 1 分ごとに送り直し、coordinator の許可の確認や認証の待ちが解けると届きます。この report を打ち直したり、送り直しを繰り返すループを作ったりしないでください。報告はこれで済んでいるので、作業を続けるかターンを終えてください`,
    );
  };
  // 送れずに終わった後、thread が同じ報告を打ち直したら、記録（status.json・報告の印の時刻・詳細の写し）はし直さず、送信だけをやり直す。
  // 打ち直すたびに写しが増え、status.json の時刻も変わると、一覧と cleanup が別の報告と見る（m-ai-player の t084 は 13 回打ち直した）。
  // 同じ報告とみなすのは、status・要約が同じで、詳細の中身が前の写しと同じ（どちらも詳細なしを含む）とき。waiting の見込みは前のまま
  if (isFile(pending) && isFile(`${dir}/status.json`)) {
    const recorded = recordedReport(`${dir}/status.json`);
    if (
      recorded !== null &&
      recorded.status === args.status &&
      recorded.summary === args.summary.replaceAll("\n", " ") &&
      (args.detailFile !== "" ? recorded.detail !== "" && sameContent(args.detailFile, recorded.detail) : recorded.detail === "")
    ) {
      // 打ち直す前に入力で報告の印が消えていれば、前の記録の時刻で置き直す
      markReport(args.status, recorded.at);
      const resent = spawnSync(`${MOD_DIR}/bin/resend-reports`, [projectDir, threadId], { stdio: ["inherit", "ignore", "ignore"] });
      if (resent.error) throw resent.error;
      if (resent.status === 0) {
        console.log("同じ報告は記録済みなので記録はし直さず、送れていなかった報告を coordinator に送りました");
        return 0;
      }
      console.error("同じ報告は記録済みなので記録はし直さず、送信だけをやり直しましたが、coordinator にはまだ送れませんでした。");
      sendFailedNote();
      return 3;
    }
  }

  const now = utcStamp(new Date());
  // 詳細は報告ごとに別のファイルへ写し、渡されたファイルにも前の報告の写しにも書かない。
  // report.md に写すと、ほかのファイルで報告したときに report.md に積み上げた前の報告が消える（pc-slow の t001）。
  // report.md そのものを渡されても写すのは、thread が次の報告で report.md を書き直しても、この報告の内容を残すため
  let detail = "";
  if (args.detailFile !== "") {
    mkdirSync(`${dir}/reports`, { recursive: true });
    const stamp = now.replace(/[-:]/g, "");
    detail = `${dir}/reports/${stamp}-${args.status}.md`;
    // 同じ秒に 2 回報告しても前の写しを上書きしない
    for (let i = 2; existsSync(detail); i++) detail = `${dir}/reports/${stamp}-${args.status}-${i}.md`;
    copyFileSync(args.detailFile, detail);
  }
  // coordinator が追加の依頼を同じ thread に送るかを、context の大きさで決められるようにする。
  // 取れなくても報告は通す。報告が coordinator に届かなくなるほうが困る
  const contextTokens = session === "" ? null : contextTokensOf(session);
  if (contextTokens === null) {
    console.error("context の大きさを取れませんでした（会話の記録が無いか、形式が変わった）。報告には付けません");
  }
  // thread が done を報告したら、coordinator が前の報告から書いた質問（question.md）は答えを待たずに済んだ（thread が自分で先へ進んだ）。
  // 残すと一覧に古い質問が出続ける。一覧が 1 回の読み直しで済むよう status.json と報告の印より先に閉じる。
  // 閉じられなくても報告は通す（報告が coordinator に届かなくなるほうが困る）。
  // blocked / needs-you では閉じない（coordinator が質問を書き直す）。waiting でも閉じない（答えを待ちながら別の作業の待ちに入ることがある）
  if (args.status === "done" && isFile(`${dir}/question.md`)) {
    const closed = spawnSync(
      `${MOD_DIR}/bin/close-question`,
      [projectDir, threadId, `答えを送る前に thread が done を報告した: ${args.summary}`],
      { stdio: ["inherit", "ignore", "inherit"] },
    );
    if (closed.error) throw closed.error;
    if (closed.status !== 0) console.error(`未回答の質問（${dir}/question.md）を回答済みにできませんでした。報告は続けます`);
  }
  const expectedAt = args.within === "" ? "" : utcStamp(new Date((Math.floor(Date.now() / 1000) + Number(args.within) * 60) * 1000));
  // 前の報告が送れないまま残っていても、この報告で置き換わる。見張りに古い報告を後から送らせない
  rmSync(pending, { force: true });
  // 一覧の mod が書きかけを読まないよう、書き終えてから置き換える
  writeJsonFile(`${dir}/status.json`, {
    status: args.status,
    summary: args.summary,
    at: now,
    ...(expectedAt === "" ? {} : { expectedAt }),
    ...(detail === "" ? {} : { detail }),
    ...(contextTokens === null ? {} : { contextTokens }),
  });
  // 一覧は報告の印の変化で読み直すので、status.json を書き終えてから置く
  markReport(args.status, now);

  const notes: string[] = [];
  if (contextTokens !== null) notes.push(`context ${formatTokens(contextTokens)}`);
  if (expectedAt !== "") notes.push(`完了見込み: ${localHourMinute(new Date(expectedAt))}`);
  // 詳細を渡さなかった報告には詳細を付けない。前の報告の詳細を指すと、この報告の内容と取り違える
  if (detail !== "") notes.push(`詳細: ${detail}`);
  let line = `[thread ${threadId} ${args.status}] ${args.summary}${notes.length > 0 ? ` (${notes.join("、")})` : ""}`;
  // 送れなかったときに残す形。引き継ぎの提案は送る時点の coordinator の context で決めるので含めない。
  // report-pending は 1 報告 3 行なので、要約の改行は空白にする
  const reportLine = line.replaceAll("\n", " ");
  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  if (coordinator === "" || isClaudeWith(coordinator, `${projectDir}/coordinator-prompt.md`) !== "running") {
    // coordinator は次に開いたときに status.json を読む
    console.log("報告を記録しました。coordinator が動いていないので送っていません");
    return 0;
  }
  // 作業の区切りで coordinator の会話が大きければ、user がその場にいるうちに引き継ぎを提案させる。
  // coordinator の会話の大きさが取れなくても報告は送る
  let proposed: { session: string; tokens: number } | null = null;
  const coordinatorSession = args.status === "waiting" ? null : coordinatorSessionOf(projectDir);
  if (coordinatorSession !== null) {
    const tokens = contextTokensOf(coordinatorSession);
    if (tokens !== null && handoffProposalDue(projectDir, coordinatorSession, tokens, HANDOFF_PROPOSE_MIN_TOKENS)) {
      line += ` [local-projects cache] coordinator の context は ${formatTokens(tokens)} です。この報告をいつもどおり扱い、返事の最後に次の 1 行を添えてください: ${handoffProposalLine(tokens)}`;
      proposed = { session: coordinatorSession, tokens };
    }
  }
  // coordinator が許可の確認や認証のダイアログで止まっていると hc send は断る（hc の blocked）。記録は済んでいるので、
  // 送信だけを report-pending に残して見張りに任せ、thread には打ち直さなくてよいことを伝える。
  // 前は set -e で hc の終了コードのまま黙って終わり、thread は記録も失敗したとみて送り直しのループを作った（m-ai-player の t084）
  if (!sendKeepingDraft(coordinator, line)) {
    writeLine(pending, `${now}\n${ownTerminal}\n${reportLine}`);
    console.error(
      `coordinator (${coordinator}) に報告を送れませんでした（上の hc の出力が理由です。coordinator が許可の確認や認証のダイアログで止まっているときに起きます）。`,
    );
    sendFailedNote();
    return 3;
  }
  if (proposed !== null) markHandoffProposed(projectDir, proposed.session, proposed.tokens);
  console.log(`報告を記録し、coordinator (${coordinator}) に送りました`);
  return 0;
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`report: ${(e as Error).message}`);
  process.exit(1);
}
