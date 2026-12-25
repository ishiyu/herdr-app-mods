// coordinator の会話を引き継ぐ: coordinator が memory/progress.md に進行状況を書いた後に呼ぶ。補助を起動してすぐ戻り、
// 補助が coordinator のターンの終わりを待って /clear を打ち、続けて progress を読んで続きに入るよう入力を送る（/pj:clear）。
// --exit を付けると、/clear の代わりに /exit で claude を終える（/pj:exit）。/clear では coordinator の system prompt が
// 新しくならないので、prompt の改訂を効かせるには、終えて open <name> --new で開き直す。開き直した会話は progress を読んで続ける。
// 入口は拡張子の無い handoff（open が書く許可の規則 Bash(<bin>/handoff *)、command の雛形の {bin}/handoff がパスを名前で指すため）で、
// import されたら動く。
//
// coordinator の claude は slash command を自分では打てない。また、ターンの最中に /clear を打つとキューに入り、
// キューで後ろに続いた入力は /clear と一緒に消える。だから、ターンが終わってから外の補助が打つ。
// 補助は、ターンの終わりを待つ間に終わった thread を片付け（cleanup --handoff）、結果を最初の入力に添える。--exit では
// 最初の入力を送る相手がいないので、結果を progress の末尾に足し、開き直した会話が progress と一緒に読む。
// memory の索引が大きくなっていれば、整理の候補を洗い出す thread も起動する（startMemoryTidy）。
//
// usage: handoff <project のフォルダ>
//        handoff --exit <project のフォルダ>
//        handoff --after-turn <project のフォルダ> <coordinator の terminal> [--exit]   （補助。handoff が自分で起動する）
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentTerms, isAgentWith, lightThreadModel, sendKeepingDraft, useAgentConfigOf } from "../lib/agent/agent.ts";
import { CHILD_MAX_BUFFER, spawnFailure } from "../lib/child-process.ts";
import { reject, usage } from "../lib/cli.ts";
import { isReachableFile, visibleNames } from "../lib/fs-glob.ts";
import { hostName, hostRunChild, hostSelf, hostStatus, hostWait, useHostOf } from "../lib/host.ts";
import { compareCodePoints, jqField, jqRawOrEmpty } from "../lib/jq.ts";
import { countChars, indexEntry, MEMORY_CANDIDATES_FILE, MEMORY_TIDIED_FILE, splitLines, SUMMARY_MAX_CHARS, summaryOf } from "../lib/memory-index.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { reopenCommand } from "../lib/reopen-command.ts";
import { rulesDir } from "../lib/rules-dir.ts";
import { sleepSeconds } from "../lib/sleep.ts";
import { renderPrompt } from "./render-prompt.ts";

// 起動するもの（補助・cleanup・start）と memory の整理の brief の {bin} に使う。本体の .ts の場所から決めるので、symlink を
// 通したパスから呼んでも実体（core/src/bin）になる
const MOD_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

const USAGE = ["[--exit] <project のフォルダ>"];

// progress がこれより古ければ、今回の引き継ぎで書いたものではないとみなし、clear しない
const PROGRESS_MAX_AGE_SEC = 600;
// ターンが終わるのを待つ上限。過ぎたら clear せず、coordinator に知らせる
const WAIT_LIMIT_SEC = 1800;
// /clear の後に送る最初の入力。補助は送り手の印（<hc from>）で包まずに送るので、<hc> の目印は付かない
const RESUME_TEXT =
  `[local-projects handoff] 会話を ${agentTerms.clearCommand} しました。prompt の「会話を始めるとき」の手順どおり、project memory の索引と progress、threads/*/status.json を読み、引き継いだ状況（動いている thread と次にやること）と、user に判断を仰ぐ件を短く伝えてください。伝えるだけにして、thread への送信や起動などの操作は user の返事を待ってから行ってください`;
// --exit で /exit を打ってから claude が終わるのを待つ回数（1 秒おき）
const EXIT_WAIT_SEC = 30;
// --exit で progress の末尾に足す節の見出し。coordinator の prompt の「会話を始めるとき」が同じ見出しを指す
const EXIT_NOTE_HEADING = "## 終了の前に handoff が足したこと";
// memory の整理の候補を洗い出す thread を起動する目安。前の整理（memory-index.ts の MEMORY_TIDIED_FILE）から索引の行がこれだけ増えたか、
// 要約が上限を超える行があれば起動する。終わった件の memory は索引の行数を見ないと溜まり続け（v7-search で外す候補 49 件）、
// 毎回起動すると引き継ぎのたびに thread 1 本の費用がかかるので、その間を取った（user が決めた。数字は様子を見て変える）
const MEMORY_TIDY_GROWTH = 10;
// 整理の thread の題名。終わっていない整理の thread を見分けるのにも使う
const MEMORY_TIDY_TITLE = "memory の整理候補の洗い出し";

// coordinator に読ませる文に入れる bin/。open が project.json の coordinator.bin に書いた、coordinator の許可の規則と同じパス
// （symlink を通したパスから開いた project ではそのパス）。無ければこの handoff の bin/
function coordinatorBinOf(project: string): string {
  const bin = jqField(readProjectConfig(`${project}/project.json`).coordinator, "bin");
  return typeof bin === "string" && bin !== "" ? bin : `${MOD_DIR}/bin`;
}

// 終わっていない（報告が無いか done でない）memory の整理の thread の id。無ければ null。
// thread.json を読めない thread は飛ばし、status.json が無い・読めない thread は報告が無いとみなす
function unfinishedMemoryTidy(project: string): string | null {
  const threads = `${project}/threads`;
  for (const id of visibleNames(threads).sort(compareCodePoints)) {
    const file = `${threads}/${id}/thread.json`;
    if (!isReachableFile(file)) continue;
    let title: string;
    try {
      title = jqRawOrEmpty(jqField(JSON.parse(readFileSync(file, "utf8")), "title"));
    } catch {
      continue;
    }
    if (title !== MEMORY_TIDY_TITLE) continue;
    let status = "";
    const statusFile = `${threads}/${id}/status.json`;
    if (isReachableFile(statusFile)) {
      try {
        status = jqRawOrEmpty(jqField(JSON.parse(readFileSync(statusFile, "utf8")), "status"));
      } catch {
        status = "";
      }
    }
    if (status !== "done") return id;
  }
  return null;
}

// /clear の後の最初の入力（--exit では progress の末尾）に添える、memory の整理の知らせ（無ければ空）。先頭に空白を 1 つ置く。
// 整理の thread は報告するまで status.json が無く、引き継いだ後の会話が「会話を始めるとき」に読む物からは見えない
function memoryTidyNote(project: string): string {
  if (existsSync(`${project}/${MEMORY_CANDIDATES_FILE}`)) {
    return ` memory の整理候補が user の答えを待っています。\`${coordinatorBinOf(project)}/memory ${project} check\` の出力のとおり、件数を示して判断を仰いでください`;
  }
  const id = unfinishedMemoryTidy(project);
  if (id !== null) {
    return ` 引き継ぎのときに handoff が、memory の整理候補を洗い出す thread ${id} を起動しました（user の承認は取らずに起動する決まり）。動いている thread と一緒に伝えてください`;
  }
  return "";
}

// memory の索引が前の整理から MEMORY_TIDY_GROWTH 行以上増えたか、要約が上限を超える行があれば、整理の候補を洗い出す thread（sonnet）を
// 起動する。洗い出しは memory の本文と issue・PR の状態を読むので、coordinator の会話の外で行う。user が引き継ぎを頼んだことを
// 起動の承認とみなす（user が決めた）。候補が user の答えを待っている間と、前の整理の thread が終わっていない間は起動しない
function startMemoryTidy(project: string): void {
  const index = `${project}/memory/MEMORY.md`;
  if (!isFileOrThrow(index) || existsSync(`${project}/${MEMORY_CANDIDATES_FILE}`)) return;
  if (unfinishedMemoryTidy(project) !== null) return;
  const entries = splitLines(readFileSync(index, "utf8")).flatMap((line) => indexEntry(line) ?? []);
  const long = entries.filter((entry) => countChars(summaryOf(entry.rest)) > SUMMARY_MAX_CHARS).length;
  const tidiedFile = `${project}/${MEMORY_TIDIED_FILE}`;
  const tidiedLine = isFileOrThrow(tidiedFile) ? readFileSync(tidiedFile, "utf8").split("\n")[0].replace(/^[ \t]+|[ \t]+$/g, "") : "";
  // 記録が無ければ、まだ一度も整理していないので 0 行から数える
  const tidied = /^[0-9]+$/.test(tidiedLine) ? Number(tidiedLine) : 0;
  if (entries.length - tidied < MEMORY_TIDY_GROWTH && long === 0) return;
  const briefDir = mkdtempSync(join(tmpdir(), "handoff-memory-tidy."));
  const brief = `${briefDir}/brief.md`;
  let started: SpawnSyncReturns<string>;
  try {
    writeFileSync(brief, renderPrompt(`${MOD_DIR}/prompts/memory-tidy-brief.md`, { bin: `${MOD_DIR}/bin`, project, rulesDir: rulesDir(), repos: [] }));
    // start の警告と失敗の理由（stderr）は、そのまま coordinator に見せる
    started = spawnSync(`${MOD_DIR}/bin/start`, [project, MEMORY_TIDY_TITLE, brief, "--model", lightThreadModel()], {
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
      maxBuffer: CHILD_MAX_BUFFER,
    });
  } finally {
    rmSync(briefDir, { recursive: true, force: true });
  }
  const failure = spawnFailure(started);
  if (failure === null) {
    writeFileSync(tidiedFile, `${entries.length}\n`);
    const at = started.stdout.indexOf("THREAD_ID=");
    const id = (at < 0 ? started.stdout : started.stdout.slice(at + "THREAD_ID=".length)).split("\n")[0];
    console.log(
      `memory の索引が前の整理から ${entries.length - tidied} 行増え、要約が ${SUMMARY_MAX_CHARS} 文字を超える行が ${long} 行あるので、整理の候補を洗い出す thread ${id} を起動しました（引き継いだ後の会話に知らせます）`,
    );
  } else {
    if (started.error !== undefined) console.error(`start を起動できません: ${failure}`);
    console.log(
      "memory の整理の候補を洗い出す thread を起動できませんでしたが、引き継ぎは続けます。上の理由の判断は仰がずに、起動できなかったことを user に 1 行で伝えてからターンを終えてください（次の引き継ぎでまた起動します）",
    );
  }
}

// 補助が裏で回す片付け。note は片付けが終わるのを待ち、結果を最初の入力に添える形で返す（1 度だけ呼ぶ）
type Cleanup = { note: () => Promise<string> };

// 片付けは haiku の要約で 1 本十数秒かかるので、ターンの終わりを待つ間に回す。user が引き継ぎを頼んだことを承認とみなす（user が決めた）。
// 出力は一時ファイルに受ける。pipe で受けると、ターンの終わりを待つ間（hc を同期で呼び続け、event loop が回らない）に pipe が埋まり、
// cleanup が書けずに止まる。終わりは spawn の直後から受け取る
function startCleanup(project: string): Cleanup {
  const outDir = mkdtempSync(join(tmpdir(), "handoff-cleanup."));
  const outFile = `${outDir}/out`;
  const fd = openSync(outFile, "w");
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(`${MOD_DIR}/bin/cleanup`, [project, "--handoff"], { stdio: ["ignore", fd, fd] });
  } finally {
    closeSync(fd);
  }
  const finished = new Promise<number>((done) => {
    child.on("error", (e) => {
      appendFileSync(outFile, `cleanup を起動できません: ${e.message}\n`);
      done(127);
    });
    // bash の wait と同じく、signal で終わったら 128 + 番号
    child.on("close", (code, signal) => done(code ?? 128 + (constants.signals[signal as NodeJS.Signals] ?? 0)));
  });
  return {
    // 1 行にする。複数行を送ると Claude Code が貼り付けた文（<pasted_content>）として包み、これまでの 1 行の知らせと扱いが変わる
    note: async () => {
      const code = await finished;
      const out = readFileSync(outFile, "utf8").replace(/\n$/, "").replaceAll("\n", " / ");
      rmSync(outDir, { recursive: true, force: true });
      if (code === 0) {
        return `引き継ぎのときに handoff が終わった thread を片付けました（user が引き継ぎを頼んだことを承認とみなす決まり）。user には片付けた件数を 1 行で伝えてください: ${out}`;
      }
      return `引き継ぎのときの終わった thread の片付けで失敗がありました（cleanup が exit ${code}）。次の出力のとおり、片付けたものと失敗を user に 1 行で伝えてください。片付けていない thread は threads/ に残っています: ${[...out].slice(0, 2000).join("")}`;
    },
  };
}

// coordinator のターンが終わるのを待つ。
//   ended    終わった
//   stopped  coordinator の claude が動いていない（hc から読めないときも含む。残ったシェルに打ち込まない）
//   timeout  WAIT_LIMIT_SEC 待っても終わらない
// state は最後に見た状態（読めなければ空）
function waitTurnEnd(project: string, coordinator: string): { result: "ended" | "stopped" | "timeout"; state: string } {
  const prompt = `${project}/coordinator-prompt.md`;
  const deadline = Date.now() + WAIT_LIMIT_SEC * 1000;
  let state = "";
  for (;;) {
    if (isAgentWith(coordinator, prompt) !== "running") return { result: "stopped", state };
    // 待てなかったときも、下で状態を読み直して決める
    hostWait(coordinator, 600);
    const status = hostStatus(coordinator);
    state = status.ok ? status.status : "";
    // ターンが終わった直後は done のことも idle のこともある
    if (state === "idle" || state === "done") break;
    if (Date.now() >= deadline) return { result: "timeout", state };
    // 許可の確認などで止まっている間、hostWait はすぐ戻るので間を置く
    if (state !== "working") sleepSeconds(5);
  }
  return { result: isAgentWith(coordinator, prompt) === "running" ? "ended" : "stopped", state };
}

// /exit を打てなかったことを coordinator に知らせて、失敗で終わる。知らせを送れなくても失敗で終わる
function tellExitFailed(coordinator: string, reason: string): never {
  sendKeepingDraft(coordinator, `[local-projects handoff] ${agentTerms.exitCommand} を打てませんでした（${reason}）。progress は残っているので、user に ${agentTerms.exitCommand} を打ってもらってください`);
  process.exit(1);
}

// --exit の補助: ターンの終わりと片付けを待ち、片付けの結果を progress に足してから /exit を打つ。
// 終えた後は最初の入力を送る相手がいないので、結果は開き直した会話が progress と一緒に読む。/exit を片付けの後にするのは、
// 終えてすぐ開き直した会話が足す前の progress を読まないためと、claude が見えている間に片付けを済ませるため
async function exitAfterTurn(project: string, coordinator: string, cleanup: Cleanup): Promise<never> {
  let waited = waitTurnEnd(project, coordinator);
  const cleanupText = await cleanup.note();
  // 整理の thread は handoff の本体がこのターンの中で起動するので、ターンが終わってから見る
  const memory = memoryTidyNote(project).replace(/^ /, "");
  appendFileSync(
    `${project}/memory/progress.md`,
    `\n${EXIT_NOTE_HEADING}\n\n` +
      `coordinator の ${agentTerms.name} を終える前に、handoff の補助が足しました。開き直した会話の最初の返答で、次を user に伝えてください。\n` +
      `- ${cleanupText}\n` +
      (memory === "" ? "" : `- ${memory}\n`),
  );
  // 片付けを待つ間に user が次の入力を送っていれば、そのターンの終わりも待つ
  if (waited.result === "ended") waited = waitTurnEnd(project, coordinator);
  // user が先に claude を終えていれば、残ったシェルに打ち込まない
  if (waited.result === "stopped") process.exit(0);
  if (waited.result === "timeout") tellExitFailed(coordinator, `${WAIT_LIMIT_SEC / 60} 分待ってもターンが終わらない。status: ${waited.state || "不明"}`);
  if (!sendKeepingDraft(coordinator, agentTerms.exitCommand)) tellExitFailed(coordinator, `${hostName()} send が失敗`);
  for (let i = 0; i < EXIT_WAIT_SEC; i++) {
    if (isAgentWith(coordinator, `${project}/coordinator-prompt.md`) !== "running") process.exit(0);
    sleepSeconds(1);
  }
  tellExitFailed(coordinator, `打った後 ${EXIT_WAIT_SEC} 秒たっても ${agentTerms.name} が終わらない`);
}

// 補助: 終わった thread を片付けながら coordinator のターンが終わるのを待ち、/clear と最初の入力を送る（--exit なら /exit を打つ）
async function afterTurn(project: string, coordinator: string, exitMode: boolean): Promise<void> {
  // hc run で起動され、coordinator の環境を受け取らない。片付け（cleanup の要約の claude -p）も project のアカウントで動かす
  useAgentConfigOf(project);
  useHostOf(project);
  const cleanup = startCleanup(project);
  if (exitMode) await exitAfterTurn(project, coordinator, cleanup);
  const waited = waitTurnEnd(project, coordinator);
  // user が coordinator を終わらせていたら、残ったシェルに打ち込まないよう何もせずに終わる。片付けは終わるまで待つ（途中で止めない）
  if (waited.result === "stopped") {
    await cleanup.note();
    return;
  }
  if (waited.result === "timeout") {
    const note = await cleanup.note();
    sendKeepingDraft(
      coordinator,
      `[local-projects handoff] ${agentTerms.clearCommand} を打てませんでした（${WAIT_LIMIT_SEC / 60} 分待ってもターンが終わらない。status: ${waited.state || "不明"}）。progress は残っているので、user に ${agentTerms.clearCommand} を打ってもらってください。${note}`,
    );
    process.exit(1);
  }
  // wait で /clear が済むのを待ってから送る。済む前に送ると、キューに入って /clear と一緒に消える
  if (!sendKeepingDraft(coordinator, agentTerms.clearCommand, 60)) {
    const note = await cleanup.note();
    sendKeepingDraft(coordinator, `[local-projects handoff] ${agentTerms.clearCommand} を打てませんでした（${hostName()} send が失敗）。progress は残っているので、user に ${agentTerms.clearCommand} を打ってもらってください。${note}`);
    process.exit(1);
  }
  const memory = memoryTidyNote(project);
  // 最初の入力は片付けが終わってから送る。後から別の入力で送ると、/clear の後の会話の返答の途中に割り込む
  const note = await cleanup.note();
  if (!sendKeepingDraft(coordinator, `${RESUME_TEXT}${memory} ${note}`)) process.exit(1);
}

async function main(args: string[]): Promise<void> {
  if (args[0] === "--after-turn") {
    if (!((args.length === 3 || (args.length === 4 && args[3] === "--exit")) && isFileOrThrow(`${args[1]}/project.json`))) usage(USAGE);
    // symlink を解かない。isAgentWith が起動引数の prompt のパスを比べるので、呼び出し側が渡したパスのまま使う
    await afterTurn(resolve(args[1]), args[2], args[3] === "--exit");
    return;
  }
  const exitMode = args[0] === "--exit";
  const rest = exitMode ? args.slice(1) : args;
  if (rest.length !== 1 || !isFileOrThrow(`${rest[0]}/project.json`)) usage(USAGE);
  const project = resolve(rest[0]);
  // project が Claude の設定フォルダを持つなら、会話の記録などをそこで引き、子の claude も同じアカウントで動かす
  useAgentConfigOf(project);
  useHostOf(project);

  const ownTerminal = hostSelf();
  if (ownTerminal === null) process.exit(1);
  if (jqRawOrEmpty(jqField(readProjectConfig(`${project}/project.json`).coordinator, "terminal")) !== ownTerminal) {
    reject(`この terminal (${ownTerminal}) はこの project の coordinator ではありません`);
  }
  const progress = `${project}/memory/progress.md`;
  if (!isFileOrThrow(progress)) reject(`${progress} がありません。進行状況を書いてから呼んでください（clear はしていません）`);
  if (Date.now() - statSync(progress).mtimeMs > PROGRESS_MAX_AGE_SEC * 1000) {
    reject(`${progress} が ${PROGRESS_MAX_AGE_SEC / 60} 分より前に書かれたままです。今回の進行状況を書き直してから呼んでください（clear はしていません）`);
  }

  // 補助はこの terminal の子にする。coordinator の terminal が終われば一緒に終わる。
  // 終了の知らせは coordinator の入力に入らない（入ると clear の後の会話に混ざる）
  // 補助は coordinator の claude が終わっても残る（terminal の program はシェルのまま）が、/exit を打った後に自分で終わる
  const helper = [`${MOD_DIR}/bin/handoff`, "--after-turn", project, ownTerminal, ...(exitMode ? ["--exit"] : [])];
  if (!hostRunChild(project, helper, true).ok) reject(`引き継ぎの補助を起動できませんでした（理由は上の ${hostName()} の出力）。clear はしていません`);
  if (exitMode) {
    console.log(
      `このターンが終わったら、終わった thread の片付けを待ってから ${agentTerms.exitCommand} で ${agentTerms.name} を終えます（片付けの結果は progress の末尾に足し、開き直した会話が読みます）。ほかの作業を始めずに、開き直すときに打つコマンド ${reopenCommand(basename(project), coordinatorBinOf(project))} を user に伝えてターンを終えてください。${agentTerms.exitCommand} までに thread の報告が届いたら、「引き継ぎ中なので、開き直した後の会話で扱います」とだけ返してください（報告は status.json に残り、開き直した会話が拾います）`,
    );
  } else {
    console.log(
      `このターンが終わったら会話を ${agentTerms.clearCommand} し、続けて progress を読むよう入力を送ります。ほかの作業を始めずにターンを終えてください。${agentTerms.clearCommand} までに thread の報告が届いたら、「引き継ぎ中なので ${agentTerms.clearCommand} の後に扱います」とだけ返してください（報告は status.json に残り、${agentTerms.clearCommand} の後の会話が拾います）`,
    );
  }
  // 補助を起動した後に行う。整理の thread を起動できなくても、引き継ぎは止めない。補助は coordinator のターンが終わるのを待つので、
  // 起動を待つ間（長くて 60 秒）に /clear されることはない
  startMemoryTidy(project);
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`handoff: ${(e as Error).message}`);
  process.exit(1);
});
