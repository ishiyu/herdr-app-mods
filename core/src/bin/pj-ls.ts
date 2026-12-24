// pj ls の本体。project の thread を、一覧のタブ（要対応・作業中・待ち・対応完了）の判定まで済ませて出す。
// 画面（TUI・後で作る Tern のプラグイン）と my-agents が、thread のファイルの置き場所や判定の写しを持たずに同じ一覧を読むための形。
// 判定は state.js をそのまま使い、写しを作らない。thread のファイルは thread-files.ts（state.js の threadIdsOf・threadOf）で読む。
// terminal の様子は bin/_host.sh の host_terminals（1 回）・host_events（--watch）から取り、hc を直接呼ばない。
//
// usage: bun pj-ls.ts <project のフォルダの絶対パス> [--json [--watch]]
//   --watch: 一覧の JSON を 1 行に詰めて、起動してすぐ 1 行、その後は中身が変わったときだけ 1 行出し続ける。
//            何も起きていない間は host に問い合わせず、ファイルも読み直さない（取りこぼしに備えた周期の見比べは stat だけ）
import { type ChildProcess, spawn } from "node:child_process";
import { watch as watchFolder } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { hasQuestion, questionTitleOf, rowsOf, tabCountsOf, tabOf, umbrellaLabel, unreadThreadIds } from "../state.js";
import { RECHECK_MS, type Thread, ThreadFiles } from "./thread-files.ts";

// 項目を消す・意味を変えるときだけ上げる。足すだけなら上げない
const VERSION = 1;
const BIN = dirname(fileURLToPath(import.meta.url));
// host_terminals の待ちの上限。host の一覧と、動いている thread の terminal の数だけの様子の読み取りにかかる時間より十分長くする
const HOST_TIMEOUT_MS = 10000;
// --watch: 取りこぼしに備えた見比べ（stat だけ。変わったファイルだけ開く）の間隔
const SWEEP_MS = 30000;
// --watch: 動いている thread の terminal のうち thread.json をまだ読めていないものを読み直す間隔
const UNREAD_MS = 1000;

// host_terminals・host_events が JSON で出す terminal の様子。中身は state.js が読む
type Terminals = unknown[];
// state.js の rowsOf の 1 行。terminal は動いている terminal の様子（無ければ null）
type Row = { thread: Thread; terminal: { address: string; status?: unknown } | null; group: string; summary: string };

// project.json の umbrella。stat が前と違うときだけ読む
class ProjectFile {
  path: string;
  stamp: string | null = null;
  umbrella = "";
  error: string | null = null;

  constructor(project: string) {
    this.path = join(project, "project.json");
  }

  async refresh(): Promise<void> {
    try {
      const st = await stat(this.path);
      const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
      if (stamp === this.stamp) return;
      this.umbrella = umbrellaLabel(JSON.parse(await readFile(this.path, "utf8")));
      this.stamp = stamp;
      this.error = null;
    } catch (e) {
      this.stamp = null;
      this.error = `project.json を読めません: ${(e as Error).message}`;
    }
  }
}

// _host.sh の関数を bash で呼ぶ子のプロセス。host のコマンド（hc など）まで含めて止められるよう、プロセスのまとまりを分ける
function spawnHost(fn: string, args: string[]) {
  return spawn("bash", ["-c", `source "$0" && ${fn} "$@"`, join(BIN, "_host.sh"), ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

function stopHost(child: ChildProcess): void {
  // pid が無いのは起動できなかったとき。止めるプロセスが無い
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}

// thread の terminal のうち動いているものの様子。thread が 1 つも terminal を持たなければ host に問い合わせない
function terminalsOf(threads: Thread[]): Promise<Terminals> {
  const addresses: string[] = [...new Set(threads.map((x) => x.terminal).filter((x) => typeof x === "string" && x !== ""))];
  if (addresses.length === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const child = spawnHost("host_terminals", addresses);
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (s: string) => {
      out += s;
    });
    child.stderr.setEncoding("utf8").on("data", (s: string) => {
      err += s;
    });
    const timer = setTimeout(() => {
      stopHost(child);
      reject(new Error(`${HOST_TIMEOUT_MS / 1000} 秒待っても応答がありませんでした`));
    }, HOST_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(JSON.parse(out));
      else reject(new Error(err.trim() || `終了コード ${code}`));
    });
  });
}

function listingOf(project: string, threads: Thread[], terminals: Terminals, umbrella: string) {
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
  const files = new ThreadFiles(project);
  try {
    await files.loadAll();
  } catch (e) {
    fail(`threads/ を読めません: ${(e as Error).message}`);
  }
  const projectFile = new ProjectFile(project);
  await projectFile.refresh();
  const error = files.errors()[0] ?? projectFile.error;
  if (error) fail(`読めないファイルがあります: ${error}`);
  const threads = files.threads();
  let terminals: Terminals;
  try {
    terminals = await terminalsOf(threads);
  } catch (e) {
    fail(`thread の terminal の様子を host から読めませんでした: ${(e as Error).message}`);
  }
  const listing = listingOf(project, threads, terminals, projectFile.umbrella);
  process.stdout.write(json ? `${JSON.stringify(listing, null, 2)}\n` : tableOf(listing));
}

// 一覧が変わるたびに 1 行出す。読めないファイルがある間は、理由を stderr に 1 行出してその回の一覧を出さない（直ったら次の変化で、
// 一覧が理由を出す前と同じでも出す）。
// host_events が終わったら、理由を stderr に 1 行出して 1 で終わる（つなぎ直すのは呼び出し側）
async function listForever(project: string): Promise<void> {
  let terminals: Terminals | null = null;
  let ready = false;
  let loadError: string | null = null;
  let last: string | null = null;
  let lastError: string | null = null;
  let pending = false;
  let unreadTimer: ReturnType<typeof setTimeout> | null = null;

  const files = new ThreadFiles(project, { onChange: () => schedule() });
  const projectFile = new ProjectFile(project);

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
  const checkUnread = (known: Terminals) => {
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

  // project.json の知らせ。ThreadFiles.handleWatch と同じく RECHECK_MS 後にもう一度見比べる（理由は thread-files.ts の RECHECK_MS）。
  // 読めなかったときは stamp を覚えないので、2 回目で読み直す
  const refreshProject = async () => {
    await projectFile.refresh();
    schedule();
    await delay(RECHECK_MS);
    await projectFile.refresh();
    schedule();
  };

  const host = spawnHost("host_events", []);
  const stop = () => {
    stopHost(host);
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, stop);
  // 読み手がいなくなった
  process.stdout.on("error", stop);

  let hostError = "";
  createInterface({ input: host.stderr }).on("line", (line) => {
    hostError = line;
    process.stderr.write(`${line}\n`);
  });
  createInterface({ input: host.stdout }).on("line", (line) => {
    terminals = JSON.parse(line);
    schedule();
  });
  host.on("close", (code) => {
    stopHost(host);
    fail(`terminal の様子を host から受けられなくなりました（${hostError || `終了コード ${code}`}）`);
  });

  // threads/ と project.json を 1 つで見張る。macOS の fs.watch（recursive）は FSEvents を使い、ファイルを開いて見張らない
  const watcher = watchFolder(project, { recursive: true }, (_event, filename) => {
    const path = filename === null ? null : String(filename).replace(/\\/g, "/");
    if (path === null || path === "threads") sweep();
    else if (path === "project.json") refreshProject();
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
if (options.includes("--watch")) await listForever(project);
else await listOnce(project, options.includes("--json"));
