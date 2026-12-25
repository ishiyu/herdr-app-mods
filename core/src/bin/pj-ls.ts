// pj ls の本体。project の thread を、一覧のタブ（要対応・作業中・待ち・対応完了）の判定まで済ませて出す。
// 画面（TUI・後で作る Tern のプラグイン）と my-agents が、thread のファイルの置き場所や判定の写しを持たずに同じ一覧を読むための形。
// 判定は state.js をそのまま使い、写しを作らない。thread のファイルは thread-files.ts（state.js の threadIdsOf・threadOf）で、
// project.json は project-file.ts で読む。
// terminal の様子は lib/host.ts の hostTerminals（1 回）・hostEvents（--watch）から取り、hc を直接呼ばない。
// host は環境ではなく project.json の host（useHostOf）で選ぶ。thread の terminal の番号は、その project を開いた host のものなので、
// 別の host の terminal の中で読んでも番号を取り違えないように。
// 1 回だけ読むときの読み方と失敗の文は、status と同じにするため thread-listing.ts に置く。
//
// usage: bun pj-ls.ts <project のフォルダの絶対パス> [--json [--watch]]
//   --watch: 一覧の JSON を 1 行に詰めて、起動してすぐ 1 行、その後は中身が変わったときだけ 1 行出し続ける。
//            何も起きていない間は host に問い合わせず、ファイルも読み直さない（取りこぼしに備えた周期の見比べは stat だけ）
import { watch as watchFolder } from "node:fs";
import { join } from "node:path";
import { choicesOf } from "../answer.js";
import { hostEvents, type ListTerminal, useHostOf } from "../lib/host.ts";
import { hasQuestion, isQuestionPending, opensDetail, questionTitleOf, rowsOf, tabCountsOf, tabOf, unreadThreadIds } from "../state.js";
import { ProjectFile } from "./project-file.ts";
import { type Thread, ThreadFiles } from "./thread-files.ts";
import { readListing, type Row } from "./thread-listing.ts";

// 項目を消す・意味を変えるときだけ上げる。足すだけなら上げない
const VERSION = 1;
// --watch: 取りこぼしに備えた見比べ（stat だけ。変わったファイルだけ開く）の間隔
const SWEEP_MS = 30000;
// --watch: 動いている thread の terminal のうち thread.json をまだ読めていないものを読み直す間隔
const UNREAD_MS = 1000;

function listingOf(project: string, threads: Thread[], terminals: ListTerminal[], umbrella: string) {
  const rows: Row[] = rowsOf(threads, terminals);
  return {
    version: VERSION,
    project,
    umbrella,
    // 一覧が変わりうるときに中身が変わるフォルダ。my-agents は thread のファイルの置き場所を知らずに、ここを監視して読み直す
    watch: join(project, "threads"),
    tabs: tabCountsOf(rows),
    threads: rows.map(({ thread, terminal, group, summary }) => ({
      id: thread.id,
      title: thread.title ?? null,
      model: thread.model ?? null,
      startedAt: thread.startedAt ?? null,
      tab: tabOf(group),
      group,
      terminal: terminal?.address ?? null,
      status: terminal?.status ?? null,
      summary,
      // bin/report は全項目を書くが、手で書いた・古い status.json では欠けることがある。欠けても項目は消さない
      report: thread.report === null
        ? null
        : {
          status: thread.report.status ?? null,
          at: thread.report.at ?? null,
          summary: thread.report.summary ?? null,
          detail: thread.report.detail ?? null,
          contextTokens: thread.report.contextTokens ?? null,
        },
      question: hasQuestion(thread) ? questionTitleOf(thread.question) : null,
      questionText: hasQuestion(thread) ? thread.question : null,
      // Luau で動く Tern のプラグインは answer.js を使えないので、選択肢のボタンに要る判定まで済ませて渡す
      choices: hasQuestion(thread) ? choicesOf(thread.question) : null,
      questionPending: isQuestionPending({ thread, group }),
      // 行を押したときに詳細を開くか（偽なら thread の画面を開く）。Luau で動く Tern のプラグインは state.js を使えないので判定を渡す
      opensDetail: opensDetail(group, terminal),
    })),
  };
}

// 人が読む表。列はタブで区切り、1 行目は列の名前
function tableOf(listing: ReturnType<typeof listingOf>): string {
  const lines: string[][] = [["タブ", "見出し", "id", "題名", "要約"]];
  for (const x of listing.threads) lines.push([x.tab, x.group, x.id, x.title ?? "", x.summary]);
  return lines.map((cells) => cells.map((cell) => cell.replace(/[\t\n]+/g, " ")).join("\t")).join("\n") + "\n";
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function listOnce(project: string, json: boolean): Promise<void> {
  const read = await readListing(project);
  if (!read.ok) fail(read.error);
  const listing = listingOf(project, read.threads, read.terminals, read.umbrella);
  process.stdout.write(json ? `${JSON.stringify(listing, null, 2)}\n` : tableOf(listing));
}

// 一覧が変わるたびに 1 行出す。読めないファイルがある間は、理由を stderr に 1 行出してその回の一覧を出さない（直ったら次の変化で、
// 一覧が理由を出す前と同じでも出す）。
// hostEvents が終わったら、理由を stderr に 1 行出して 1 で終わる（つなぎ直すのは呼び出し側）
async function listForever(project: string): Promise<void> {
  let terminals: ListTerminal[] | null = null;
  let ready = false;
  let loadError: string | null = null;
  let last: string | null = null;
  let lastError: string | null = null;
  let pending = false;
  let unreadTimer: ReturnType<typeof setTimeout> | null = null;

  const files = new ThreadFiles(project, { onChange: () => schedule() });
  const projectFile = new ProjectFile(project, { onChange: () => schedule() });

  // 同じ理由は続けて出さない。一覧を出したら忘れる（同じ理由がまた起きたら出す）
  const report = (error: string) => {
    if (error === lastError) return;
    lastError = error;
    process.stderr.write(`${error}\n`);
  };

  // 出すかどうかの判断を次の tick にまとめる（ファイルを 1 つ読むたびに判断しない）
  const schedule = () => {
    if (pending) return;
    pending = true;
    setImmediate(flush);
  };

  const flush = () => {
    pending = false;
    if (!ready || terminals === null) return;
    checkUnread(terminals);
    const fileError = files.errors()[0];
    const error = loadError ?? (fileError ? `読めないファイルがあります: ${fileError}` : projectFile.error);
    if (error) {
      report(error);
      return;
    }
    // 理由を出した後は、一覧が前と同じでも出し直す。呼び出し側（TUI）は次の一覧の行を受けて、出していた理由を消す
    const recovered = lastError !== null;
    lastError = null;
    const line = JSON.stringify(listingOf(project, files.threads(), terminals, projectFile.umbrella));
    if (line === last && !recovered) return;
    last = line;
    process.stdout.write(`${line}\n`);
  };

  // bin/start は terminal を起動してから thread.json を書く。書いた知らせを取りこぼしても一覧に出るよう、読めるまで読み直す
  const checkUnread = (known: ListTerminal[]) => {
    if (unreadTimer !== null) return;
    const ids: string[] = unreadThreadIds(project, known, files.threads());
    if (!ids.length) return;
    unreadTimer = setTimeout(async () => {
      unreadTimer = null;
      await Promise.all(ids.map((id) => files.refresh(id).catch((e) => report(`thread のファイルを読めません: ${e.message}`))));
      if (terminals !== null) checkUnread(terminals);
    }, UNREAD_MS);
  };

  const sweep = async () => {
    try {
      await files.sweep();
      loadError = null;
    } catch (e) {
      loadError = `threads/ を読めません: ${(e as Error).message}`;
    }
    await projectFile.refresh();
    schedule();
  };

  const host = hostEvents((changed) => {
    terminals = changed;
    schedule();
  });
  const stop = () => {
    host.stop();
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, stop);
  // 読み手がいなくなった
  process.stdout.on("error", stop);
  const ended = (reason: string) => fail(`terminal の様子を host から受けられなくなりました（${reason}）`);
  host.done.then(({ code, reason }) => {
    // host のコマンドが終わっても、それが起こした子が残っていれば止める
    host.stop();
    ended(reason || `終了コード ${code}`);
  }, (e: Error) => ended(e.message));

  // threads/ と project.json を 1 つで見張る。macOS の fs.watch（recursive）は FSEvents を使い、ファイルを開いて見張らない
  const watcher = watchFolder(project, { recursive: true }, (_event, filename) => {
    const path = filename === null ? null : String(filename).replace(/\\/g, "/");
    if (path === null || path === "threads") sweep();
    else if (path === "project.json") projectFile.handleWatch();
    else if (path.startsWith("threads/")) files.handleWatch(path.slice("threads/".length)).catch((e) => report(`thread のファイルを読めません: ${e.message}`));
  });
  watcher.on("error", (e) => {
    process.stderr.write(`project のフォルダを監視できません（${SWEEP_MS / 1000} 秒ごとの見比べで追いつきます）: ${e.message}\n`);
  });

  try {
    await files.loadAll();
  } catch (e) {
    loadError = `threads/ を読めません: ${(e as Error).message}`;
  }
  await projectFile.refresh();
  ready = true;
  schedule();
  setInterval(sweep, SWEEP_MS);
}

const [project, ...options] = process.argv.slice(2);
try {
  useHostOf(project);
} catch (e) {
  // JSON として読めないときの文にはファイルの名前が入らないので、一覧の失敗（project-file.ts）と同じ前置きを付ける
  fail(`project.json を読めません: ${(e as Error).message}`);
}
if (options.includes("--watch")) await listForever(project);
else await listOnce(project, options.includes("--json"));
