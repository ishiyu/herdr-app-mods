// 起動済みの thread に追加の依頼・回答を送る。thread の claude が動いていなければ（再起動で terminal が消えた・
// 一覧から停止した）、同じ会話を --resume で起こしてから送る。coordinator が呼ぶ。
// ただし、prompt cache が切れた大きな会話（最後の API 呼び出しから HANDOFF_IDLE_MIN 分以上・context が HANDOFF_MIN_TOKENS 以上）
// には送らず、最後の報告と本文を brief にした新しい thread を起動して続ける（引き継ぎ）。cache が切れた会話に送ると、次の
// 呼び出しで会話全体を cache に書き直し、入力単価の 2 倍がかかる。起動直後の thread は約 80k なので、大きな会話は作り直すより安い。
//
// 引き継ぎ先は、thread.json の repos（start の --repo）と同じ repo の thread 用の決まりを prompt に写して起動する。
// 再開と引き継ぎは、thread.json の chrome（start の --chrome）と同じ指定で起こす。欄の無い thread（指定ができる前に起動した
// thread）は、起動のときの状態（user の既定で有効）のまま有効で起こす。再開で切っても、会話の冒頭に入った Chrome の分は
// 履歴に残って入力は減らず、ブラウザを使う途中の作業を壊すため。
// 常駐の形（start の --lean）も、thread.json の lean と同じ指定で起こす。欄の無い thread は常駐の形ではない。
// --chrome: Chrome を切って起動した thread で有効にして送る（thread.json の chrome を true にする）。claude が動いていれば
//           止めて、同じ会話を有効にして再開する（動いている claude の Chrome は後から変えられない）。作業中・許可待ちと、
//           入力欄に人の書きかけ（退避を含む）があるときは止めない。入力欄が claude の出した次の入力の候補なら止める（見分けるのに
//           最大で約 1 分かかる）
//
// 送る本文は、いつも <hc from="<project.json の coordinator.terminal>">本文</hc> で包む。thread の側で、coordinator の中継と、
// user が thread の画面で直接打った入力を見分けられるようにするため（dot-claude の retrospective が直接の発話だけを数える）。
// hc send は送り手の HC_TERMINAL_ID から同じ形で包むが、包まずに届いた送信があり（inquiry の t051 で、動いている thread への
// 6 回がすべて素のまま）、再開の最初のメッセージ（claude の引数）は hc を通らないので包まれない。hc には包ませず（HC_TERMINAL_ID を
// 外して送る）、ここで 1 回だけ包む。引き継ぎ先の brief は新しい thread の最初のメッセージなので包まない（thread の指示は、最初の
// メッセージが <hc from> で始まると brief が届かなかったとみなす）
//
// 入口は拡張子の無い message（coordinator の許可の規則と prompt が Bash(<bin>/message *) とパスを名前で指すため）で、import されたら動く。
//
// usage: message <project のフォルダ> <thread の id> [--chrome] <本文>
//        message <project のフォルダ> <thread の id> [--chrome] --file <本文のファイル>
// stdout: 送ったとき「送信 → <id> (<terminal>)」か「再開して送信 → <id> (<terminal>)」（--chrome で有効にしたら末尾に
//         「（Chrome を有効にした）」）。
//         引き継いだとき「引き継いで起動 → <新 id> (<terminal>)（…）」、以後の扱い、「THREAD_ID=<新 id>」の 3 行
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DRAFT_POLL_SEC,
  DRAFT_WAIT_SEC,
  inputBoxIsEmpty,
  inputBoxOf,
  inputBoxStashed,
  isClaudeWith,
  screenOf,
  sendKeepingDraft,
  sleepSeconds,
} from "../lib/claude-terminal.ts";
import { useClaudeConfigOf } from "../lib/claude-config.ts";
import { reject, usage } from "../lib/cli.ts";
import { localDateHourMinute, parseUtcStamp, utcStamp } from "../lib/clock.ts";
import { formatTokens } from "../lib/handoff-proposal.ts";
import { hostGet, hostKeys, hostKill, hostSendUnsigned, hostStatus } from "../lib/host.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { threadEffort } from "../lib/launch-thread.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { CURRENT_REPORT_FILE, clearCurrentReport, showReportOrWarn } from "../lib/report-mark.ts";
import { contextTokensOf, lastApiCallEpoch, turnEnded } from "../lib/transcript.ts";

const BIN = dirname(fileURLToPath(import.meta.url));
const USAGE = ["<project のフォルダ> <thread の id> [--chrome] (<本文> | --file <本文のファイル>)"];

// 引き継ぐ条件。cache の寿命は 1 時間で、最後の API 呼び出しの時刻（会話の記録の応答の時刻）は寿命の起点より数分遅いことがある
// （transcript.ts の lastApiCallEpoch）ので、5 分の余裕を持たせる
const HANDOFF_IDLE_MIN = 55;
// これより小さい会話は、作り直しても入力 300k トークン分以下で、新しい thread の起動（80k の書き込みとファイルの読み直し）と
// 大差ない。情報が落ちない分、そのまま送る
const HANDOFF_MIN_TOKENS = 150000;

type Json = Record<string, unknown>;

// jq -er '.<欄>' と同じく、無い・null・false なら投げる（空の文字列は通す）
function required(object: Json, key: string, path: string): string {
  if (!present(object[key])) throw new Error(`${path} に ${key} がありません`);
  return jqRaw(object[key]);
}

// jq の if <値> then … と同じく、null・false・無いもののほかを真とみなす
function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

// test -s と同じく、あって大きさが 0 でないか
function hasContent(path: string): boolean {
  try {
    return statSync(path).size > 0;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

// thread の claude を bash の launch_thread で起動し、起動した terminal の番号を返す。起動できなければ null（理由は launch_thread が
// stderr に出している）
function launchThread(args: {
  dir: string;
  model: string;
  chrome: boolean;
  lean: boolean;
  display: string;
  message: string;
  session: string;
  extraArgs: string[];
}): string | null {
  const result = spawnSync(
    "bash",
    [
      "-c",
      'source "$0" && launch_thread "$@"',
      join(BIN, "_lib.sh"),
      args.dir,
      BIN,
      args.model,
      String(args.chrome),
      String(args.lean),
      args.display,
      args.message,
      args.session,
      ...args.extraArgs,
    ],
    { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) return null;
  return result.stdout.replace(/\n+$/, "");
}

function main(args: string[]): void {
  if (!(args.length >= 3 && isFileOrThrow(`${args[0]}/project.json`))) usage(USAGE);
  const projectDir = resolve(args[0]);
  const threadId = args[1];
  let rest = args.slice(2);
  const enableChrome = rest[0] === "--chrome";
  if (enableChrome) rest = rest.slice(1);
  if (!(rest.length === 1 || (rest.length === 2 && rest[0] === "--file"))) usage(USAGE);
  const dir = `${projectDir}/threads/${threadId}`;
  if (!/^t[0-9]+$/.test(threadId) || !isFileOrThrow(`${dir}/thread.json`)) {
    reject(`thread ${threadId} がありません（${dir}/thread.json が無い）`);
  }
  // bash の $(cat <ファイル>) と同じく、ファイルの本文は末尾の改行を落とす
  const text = rest.length === 2 ? readFileSync(rest[1], "utf8").replace(/\n+$/, "") : rest[0];
  if (text === "") reject("本文が空です");

  // project が Claude の設定フォルダを持つなら、会話の記録などをそこで引き、子の claude も同じアカウントで動かす
  useClaudeConfigOf(projectDir);
  const threadFile = `${dir}/thread.json`;
  const projectFile = `${projectDir}/project.json`;
  const thread = readProjectConfig(threadFile);
  const project = readProjectConfig(projectFile);
  // ask で作った質問だけの行には、送る相手の claude がいない
  if (jqRawOrEmpty(thread.kind) === "question") {
    reject(
      `${threadId} は ask で作った質問だけの行で、送る相手の thread がありません。答えを thread に伝えるなら元の thread（無ければ新しく起動する thread）に送り、この行は close-question で閉じてください`,
    );
  }
  // 引き継いだ thread は止めてあり、続きは引き継ぎ先にある。旧 id に送ると、引き継ぎ先と別に古い会話を再開してしまう
  const successor = jqRawOrEmpty(thread.supersededBy);
  if (successor !== "") {
    reject(`thread ${threadId} は ${successor} に引き継ぎ済みです（cache が切れていたので新しい thread で続けた）。${successor} に送ってください`);
  }
  let terminal = required(thread, "terminal", threadFile);
  const name = required(project, "name", projectFile);
  const coordinator = jqRawOrEmpty(jqField(project.coordinator, "terminal"));
  if (coordinator === "") {
    reject(`${projectFile} に coordinator の terminal がありません。open で project を開いた coordinator から送ってください`);
  }
  const wrapped = `<hc from="${coordinator}">${text}</hc>`;
  const title = required(thread, "title", threadFile);
  const model = required(thread, "model", threadFile);
  const sessionId = required(thread, "sessionId", threadFile);
  let chrome = thread.chrome !== false;
  const lean = thread.lean === true;
  const repos = present(thread.repos) ? thread.repos : [];
  if (!Array.isArray(repos)) throw new Error(`${threadFile} の repos が配列ではありません`);
  // 空でなければ、切っていた Chrome をこの message で有効にする
  let chromeNote = "";
  if (enableChrome && !chrome) {
    chrome = true;
    chromeNote = "（Chrome を有効にした）";
  }

  // 送った時点で、coordinator が書いた質問（question.md）は済んだことになる（答えか、coordinator が済ませたことを伝えた）。
  // 残すと一覧に古い質問が出続ける。送れた後に呼ぶ。閉じられなくても送信は済んでいるので、失敗にせず理由を出す
  // （失敗にすると、coordinator が同じ本文を送り直す）
  const closeQuestion = (): void => {
    if (!isFileOrThrow(`${dir}/question.md`)) return;
    const closed = spawnSync(`${BIN}/close-question`, [projectDir, threadId, "--answer", text], { stdio: "inherit" });
    if (closed.error) console.error(closed.error.message);
    if (closed.status !== 0) {
      console.error(`送信はしましたが、質問（${dir}/question.md）を回答済みにできませんでした。close-question で閉じてください`);
    }
  };

  // thread の claude が動いているか。動いていれば、引き継ぐときに止める
  const claude = isClaudeWith(terminal, `${dir}/system-prompt.md`);
  if (claude === "unreadable") {
    // 読めないのを止まっているとみなして再開すると、動いている claude の横に同じ会話をもう 1 本起こす
    reject(
      `thread ${threadId} の terminal（${terminal}）の状態を hc から読めなかったので、送っていません（再開もしていません）。少し待って同じコマンドを繰り返してください`,
    );
  }
  const claudeRunning = claude === "running";

  // 引き継ぐかを決め、引き継ぐなら理由（経過の分と context の大きさ）を返す。
  // 会話の記録が無い・応答の行が無い（起動直後など）ときは、cache が切れたと言えないので引き継がない。
  // 作業中・許可待ちの claude は止めない（応答を待たずに長く動く subagent の作業や、user の許可を待つ操作を失う）。
  // 作業中なら本文は入力のキューに入り、許可待ちなら hc send が断る（これまでどおり）
  const handoffNote = ((): string | null => {
    const last = lastApiCallEpoch(sessionId);
    if (last === null) return null;
    const tokens = contextTokensOf(sessionId);
    if (tokens === null) return null;
    const idle = Math.floor((Math.floor(Date.now() / 1000) - last) / 60);
    if (!(idle >= HANDOFF_IDLE_MIN && tokens >= HANDOFF_MIN_TOKENS)) return null;
    if (claudeRunning) {
      const state = hostStatus(terminal);
      if (!state.ok || state.status === "working" || state.status === "blocked") return null;
    }
    return `最後の API 呼び出しから ${idle} 分、context ${formatTokens(tokens)}`;
  })();

  // 新しい thread の brief。前の thread の最後の報告（status.json の要約と、その報告の詳細の写し）、閉じる前の質問、移す worktree、
  // 今回の本文を入れる。質問は coordinator が選択肢を A・B… と書き直していることがあり、本文が「A で」だけでも通じるように入れる
  function handoffBrief(note: string): string {
    let out = `# 前の thread（${threadId}「${title}」）の続き\n\n`;
    out += `前の thread は prompt cache が切れていた（${note}）ので、再開せずこの thread で続ける。前の thread は止めた（もう動かさない）。\n\n`;
    out += `- 前の thread の依頼: ${dir}/brief.md（必要なときだけ読む）\n`;
    // thread は起動時に索引を読まず brief の「関係する memory」だけを読むので、前の依頼の欄を指す（写すと書式に依存する）
    out += "- 関係する memory: 前の thread の依頼（上の brief.md）の「関係する memory」に挙がったもの。始める前に読む\n";
    out += `- 前の thread の作業フォルダ: ${dir}/（報告の写しは reports/。片付けた後は ${projectDir}/threads/.deleted/${threadId}/）\n`;
    if (hasContent(`${dir}/worktrees.txt`)) {
      out += "- 前の thread が作った worktree は、この thread の worktrees.txt に移した。続きはそこで作業する（新しく作ったらこれまでどおり足す）:\n";
      for (const line of readFileSync(`${dir}/worktrees.txt`, "utf8").split("\n")) {
        if (line !== "") out += `  - ${line}\n`;
      }
    }
    out += "\n## 前の thread の最後の報告\n\n";
    if (isFileOrThrow(`${dir}/status.json`)) {
      const status = readProjectConfig(`${dir}/status.json`);
      if (typeof status.at !== "string") throw new Error(`${dir}/status.json の at が文字列ではありません`);
      out += `${jqRaw(status.status)}（${localDateHourMinute(parseUtcStamp(status.at))}）: ${jqRaw(status.summary)}\n`;
      const detail = jqRawOrEmpty(status.detail);
      if (detail !== "" && isFileOrThrow(detail)) out += `\n${readFileSync(detail, "utf8")}`;
    } else {
      out += "前の thread はまだ報告していない。作業の跡は前の thread の作業フォルダ（report.md など）にある。\n";
    }
    if (isFileOrThrow(`${dir}/question.md`)) {
      out += "\n## 前の thread の報告を受けて、coordinator が user に聞いたこと\n\n";
      out += "今回の依頼は、この質問への user の答えのことがある。\n\n";
      out += readFileSync(`${dir}/question.md`, "utf8");
    }
    out += `\n## 今回の依頼\n\n${text}\n`;
    return out;
  }

  // 新しい thread を起動して続け、前の thread を止める。前の thread を止める・引き継ぎ先を書くのは、新しい thread の起動が
  // 成功した後にする（起動に失敗したら、前の thread はそのまま残り、coordinator はこれまでどおり判断できる）。
  // 起動の後の手順が失敗しても、本文は新しい thread に届いているので失敗にせず理由を出す（失敗にすると、coordinator が送り直して
  // もう 1 本起動する）
  function handOff(note: string): void {
    // 題名に（続き）を重ねない
    const newTitle = title.endsWith("（続き）") ? title : `${title}（続き）`;
    const briefDir = mkdtempSync(join(tmpdir(), "message-"));
    let started;
    try {
      const brief = join(briefDir, "brief.md");
      writeFileSync(brief, handoffBrief(note));
      // 前の thread は起動の後に止めるので、brief の末尾の「動いている thread」に載せない
      const startArgs = [projectDir, newTitle, brief, "--model", model, "--handoff-from", threadId];
      if (chrome) startArgs.push("--chrome");
      if (lean) startArgs.push("--lean");
      // 前の thread と同じ repo の thread 用の決まりを写す。欄の無い thread（欄ができる前に起動した）は start の既定（project を置いた repo）
      for (const repo of repos as unknown[]) startArgs.push("--repo", jqRaw(repo));
      started = spawnSync(`${BIN}/start`, startArgs, { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
    } finally {
      rmSync(briefDir, { recursive: true, force: true });
    }
    if (started.error) console.error(started.error.message);
    if (started.status !== 0) reject(`引き継ぎ先の thread を起動できなかったので、${threadId} はそのまま残しています（止めていない）。`);
    let newId = "";
    let newTerminal = "";
    for (const line of started.stdout.split("\n")) {
      if (line.startsWith("THREAD_ID=")) newId = line.slice("THREAD_ID=".length);
      else if (line.startsWith("TERMINAL=")) newTerminal = line.slice("TERMINAL=".length);
    }
    const now = utcStamp(new Date());
    const newDir = `${projectDir}/threads/${newId}`;

    // 引き継ぎ先は、見張り（bin/watch）と一覧と cleanup が読む。前の thread の最後の報告が waiting・needs-you のままだと、
    // 見張りが見込みの過ぎた待ちを知らせ、coordinator が会話を始めるときに質問を書き直す。報告の status を superseded にし、
    // 前の報告の要約は summary に、詳細の写し（detail）と context の大きさは残す（一覧で開くと前の報告の詳細が出る）。
    // 一覧が読み直すきっかけは terminal の変化なので、前の thread を止める前に書く
    try {
      const updated = readProjectConfig(threadFile);
      updated.supersededBy = newId;
      writeJsonFile(threadFile, updated);
    } catch (e) {
      console.error((e as Error).message);
      console.error(`${newId} を起動しましたが、${threadId} の thread.json に引き継ぎ先を書けませんでした。${threadId} には送らないでください`);
    }
    try {
      const previous = isFileOrThrow(`${dir}/status.json`) ? (JSON.parse(readFileSync(`${dir}/status.json`, "utf8")) as unknown) : null;
      const superseded: Json = {
        status: "superseded",
        summary:
          `${newId} に引き継いだ（prompt cache が切れていたので再開せず）。` +
          (present(previous)
            ? `それまでの最後の報告: ${jqRaw(jqField(previous, "status"))} — ${jqRaw(jqField(previous, "summary"))}`
            : "それまでに報告は無い"),
        at: now,
        supersededBy: newId,
      };
      if (present(jqField(previous, "detail"))) superseded.detail = jqField(previous, "detail");
      if (present(jqField(previous, "contextTokens"))) superseded.contextTokens = jqField(previous, "contextTokens");
      writeJsonFile(`${dir}/status.json`, superseded);
    } catch (e) {
      console.error((e as Error).message);
      console.error(`${threadId} の status.json を引き継ぎ済みにできませんでした（見張りが前の報告の遅れを知らせることがあります）`);
    }
    // ふつうに送る経路と同じく、前の報告は済んだことにする。claude を止められなかったとき、印とラベルが残ると、sidebar（my-agents。
    // terminal ごとにラベルで決める）が needs-you のまま Needs you に出し続ける。止める前に消す（止めた terminal にラベルを付けに
    // 行かない）。terminal が無い（再起動の後など）ならラベルも無いので消しに行かない（毎回「変えられませんでした」と出さない）
    try {
      clearCurrentReport(dir);
    } catch (e) {
      console.error((e as Error).message);
      console.error(`${threadId} の報告の印（${dir}/${CURRENT_REPORT_FILE}）を消せませんでした。消してください`);
    }
    // ここから先で投げても（stat が ENOENT 以外で失敗する、hc を起動できない、など）、新しい thread は起動済みなので、
    // 理由を出して 3 行の出力（THREAD_ID）まで進める
    try {
      const got = hostGet(terminal, "ignore");
      if (got.ok || got.code !== 3) showReportOrWarn(terminal);
      // worktree は 1 つの thread だけが記録する。cleanup は thread ごとに記録した worktree を消すので、両方に残すと、
      // 前の thread を片付けるときに、新しい thread が使っている worktree を消しうる。新しい thread がもう足していても消さないよう、後ろに足す
      if (hasContent(`${dir}/worktrees.txt`)) {
        let appended = false;
        try {
          appendFileSync(`${newDir}/worktrees.txt`, readFileSync(`${dir}/worktrees.txt`));
          appended = true;
        } catch (e) {
          console.error((e as Error).message);
          console.error(`${threadId} の worktrees.txt を ${newId} に移せませんでした。手で移してください`);
        }
        if (appended) rmSync(`${dir}/worktrees.txt`, { force: true });
      }
      // 見張りが控えた PR（prs.json）も worktree と一緒に移す。見張りは引き継いだ thread を見ないので、残すと新しい thread で
      // 同じ PR を見つけ直し、知らせ済みの変化（merge queue に入った、など）をもう一度知らせる。新しい thread はまだ PR を控えていない
      if (isFileOrThrow(`${dir}/prs.json`) && !existsSync(`${newDir}/prs.json`)) {
        try {
          renameSync(`${dir}/prs.json`, `${newDir}/prs.json`);
        } catch (e) {
          console.error((e as Error).message);
          console.error(`${threadId} の prs.json を ${newId} に移せませんでした。手で移してください`);
        }
      }
      closeQuestion();
      if (claudeRunning && !hostKill(terminal, "ignore").ok) {
        console.error(`${threadId} の claude（terminal ${terminal}）を止められませんでした。止めてください`);
      }
    } catch (e) {
      console.error((e as Error).message);
      console.error(
        `${newId} を起動しましたが、${threadId} の後始末（報告のラベル・worktrees.txt・prs.json・質問・claude を止める）の途中で止まりました。残った分を手で片付けてください`,
      );
    }
    console.log(`引き継いで起動 → ${newId} (${newTerminal})（${threadId} はキャッシュ切れのため再開せず。${note}）${chromeNote}`);
    console.log(`以後この件は ${newId} で扱い、${threadId} には送らないでください（user が ${threadId} で答えても ${newId} に送る）`);
    console.log(`THREAD_ID=${newId}`);
  }

  if (handoffNote !== null) {
    handOff(handoffNote);
    return;
  }

  if (claudeRunning && chromeNote === "") {
    // 包むのは wrapped の 1 回だけにする（送り手の印を付けさせると host も包む）。
    // 送れなければ、印を消さず・質問を閉じずに失敗する。hostSendUnsigned はこの後に起こす子（ラベルの hc・close-question）の
    // 環境からも HC_TERMINAL_ID を外す。いまはどちらも HC_TERMINAL_ID を読まない。送信の後に送り手の印が要る処理を足すなら、
    // 送る直前で外して直後に戻す形にする
    hostSendUnsigned();
    if (!sendKeepingDraft(terminal, wrapped)) process.exit(1);
    // 答えを送った時点で前の報告は済んだことになる。残すと、一覧が作業の終わった後も「あなた待ち」のままになる
    clearCurrentReport(dir);
    showReportOrWarn(terminal);
    console.log(`送信 → ${threadId} (${terminal})`);
    closeQuestion();
    return;
  }

  // 止めずに失敗する。止めると消えるもの（入力欄の書きかけ・作業）があるときに使う
  function refuseRestart(reason: string, action: string): never {
    reject(`thread ${threadId} の${reason}ので、止めて Chrome を有効にすることはしていません（本文も送っていません）。${action}`);
  }
  const ASK_USER_TO_CLEAR = "user に、thread の画面の書きかけを送るか消してもらうよう 1 行で伝え、済んだら同じコマンドで送り直してください";
  const STASHED_REASON = "画面に退避した書きかけ（入力欄の上の「draft stashed」）があり、止めると消える";
  const ASK_USER_TO_UNSTASH =
    "user に、thread の画面で入力欄が空のときに Ctrl+S を押すと退避した書きかけが入力欄に戻ることを伝え、戻した書きかけを送るか消してもらい、済んだら同じコマンドで送り直してください";
  // hc から画面を読めなければ、理由（hc が stderr に出す）のほかは何も出さずに失敗する
  const screenOrExit = (): string => screenOf(terminal) ?? process.exit(1);

  // 入力欄の中身（空でない）が、人の書きかけではなく claude が出した次の入力の候補（灰色の文字）だと確かめる。書きかけなら失敗して終わる。
  // 画面は色を落とすので、中身では見分けられない。claude の Ctrl+S（退避）は、書きかけなら退避して入力欄の上に退避の印を出し、
  // 候補には何もしない（t096・t098 で実機で確認）。人が打っている途中に押すと打った分が退避に入り、戻すまでに続けて打たれると
  // 戻す Ctrl+S が退避を上書きするので、入力欄が DRAFT_WAIT_SEC 秒変わらなくなってから押す（sendKeepingDraft と同じ待ち）。
  // 変わったら人が打っているので押さずに失敗する。空になれば（人が送ったか消した）確かめる物が無いので成功する（呼び出し側が
  // 状態を見直す）。書きかけだったら、もう一度 Ctrl+S を押して入力欄に戻してから失敗する（止めないので、退避に残すと user には
  // 入力欄が空に見える）。Ctrl+S が退避でなくなる設定（keybindings.json で chat:stash を別のキーにする）では見分けられない
  const confirmSuggestion = (box: string): void => {
    for (let still = 0; still < DRAFT_WAIT_SEC; ) {
      // sendKeepingDraft と同じく外の sleep で待つ
      sleepSeconds(DRAFT_POLL_SEC);
      still += DRAFT_POLL_SEC;
      const screen = screenOrExit();
      if (inputBoxStashed(screen)) refuseRestart(STASHED_REASON, ASK_USER_TO_UNSTASH);
      const current = inputBoxOf(screen);
      if (current === null) {
        refuseRestart("画面の入力欄が読めない（ダイアログなどが出ている）", "user に thread の画面を確かめてもらい、済んだら同じコマンドで送り直してください");
      }
      if (inputBoxIsEmpty(current)) return;
      if (current !== box) refuseRestart("画面の入力欄で user が打っている（中身が変わっている）", ASK_USER_TO_CLEAR);
    }
    if (!hostKeys(terminal, "ctrl+s").ok) process.exit(1);
    const screen = screenOrExit();
    if (!inputBoxStashed(screen) && inputBoxOf(screen) === box) return;
    // 退避された（印が読めなくても、入力欄が変われば退避とみる）。押した後の入力欄（2.1.326 からは次の候補が出る）が変わって
    // いなければ、もう一度押して戻す。変わっていれば人が打ち始めたので、押すと打った分で退避を上書きする
    const pressed = inputBoxOf(screen);
    const again = screenOf(terminal);
    if (again !== null && pressed !== null && inputBoxOf(again) === pressed && hostKeys(terminal, "ctrl+s").ok) {
      const restored = screenOf(terminal);
      if (restored !== null && !inputBoxStashed(restored) && inputBoxOf(restored) === box) {
        refuseRestart(
          "画面の入力欄に人の書きかけがある（Ctrl+S で退避できたので、claude が出す入力の候補ではない。確かめた後に入力欄へ戻した）",
          ASK_USER_TO_CLEAR,
        );
      }
    }
    refuseRestart("画面の入力欄に人の書きかけがあり、確かめるために Ctrl+S で退避した後、入力欄に戻せなかった", ASK_USER_TO_UNSTASH);
  };

  // Chrome を切って動いている claude は、止めてから有効にして再開する。作業中・許可待ちの claude は止めない（引き継ぎと同じ）
  const refuseIfBusy = (): void => {
    const status = hostStatus(terminal);
    if (!status.ok) process.exit(1);
    const state = status.status;
    // バックグラウンドのコマンド（Bash の run_in_background）や subagent が動いている間は、ターンが終わっていても working と出る。
    // 止めるとそれも止まる（thread が使っているポートの転送などを含む）ので止めないが、user が止めてよいと言うときの出口を出す
    if (state === "working" && turnEnded(sessionId) === true) {
      refuseRestart(
        " claude はターンを終えていますが、バックグラウンドで動いているコマンドか subagent があるので作業中（working）と出ていて、止めるとそれも止まる",
        "止めてよいかを user に 1 行で聞き、よければ user に thread の画面で /exit を打ってもらってから、同じコマンドで送り直してください（止まった thread は再開して送ります）",
      );
    }
    if (state === "working" || state === "blocked") {
      refuseRestart(` claude は作業中か許可の確認の待ち（${state}）な`, "thread の次の報告を待ってから、同じコマンドで送り直してください");
    }
  };
  // 入力欄の書きかけや退避があれば止めない（止めると、user が thread の画面に打っていた入力が消える。退避も再開で戻らない）。
  // claude が出した次の入力の候補は、止めて消えてよい
  if (claudeRunning) {
    refuseIfBusy();
    const screen = screenOf(terminal);
    if (screen !== null) {
      if (inputBoxStashed(screen)) refuseRestart(STASHED_REASON, ASK_USER_TO_UNSTASH);
      const box = inputBoxOf(screen);
      if (box !== null && !inputBoxIsEmpty(box)) {
        confirmSuggestion(box);
        // 待っている間に、人が送って作業を始めた・許可の確認が出たかもしれない
        refuseIfBusy();
      }
    }
    if (!hostKill(terminal, "ignore").ok) {
      reject(
        `thread ${threadId} の claude（terminal ${terminal}）を止められなかったので、Chrome を有効にして再開していません（本文も送っていません）。このことを user に 1 行で伝えてください`,
      );
    }
  }

  const launched = launchThread({
    dir,
    model,
    chrome,
    lean,
    display: `${name}/${threadId} ${title}`,
    message: wrapped,
    session: sessionId,
    extraArgs: ["--resume", sessionId],
  });
  if (launched === null) process.exit(1);
  terminal = launched;
  // 再開では start のときと違う effort で起こしうる（組を変えた前に起動した thread）ので、起こした値に書き直す。
  // chrome は、欄の無い thread にも、起こした値を書く
  const updated = readProjectConfig(threadFile);
  updated.terminal = terminal;
  updated.effort = threadEffort(model);
  updated.chrome = chrome;
  writeJsonFile(threadFile, updated);
  console.log(`再開して送信 → ${threadId} (${terminal})${chromeNote}`);
  closeQuestion();
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`message: ${(e as Error).message}`);
  process.exit(1);
}
