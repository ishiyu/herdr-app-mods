// project の thread の一覧を 1 回読む部品。pj ls（pj-ls.ts）と status（status.ts）が同じ読み方・同じ失敗の文で読む。
// thread のファイルは thread-files.ts で、project.json は project-file.ts で読み、thread が持つ terminal の様子は
// bin/_host.sh の host_terminals から 1 回取る（hc を直接呼ばない）。見出し・タブの判定は呼び出し側が state.js の rowsOf・tabOf でする。
// 読む部品（thread-files.ts・project-file.ts）が bin/ にあるので、lib/ が bin/ を import しないよう bin/ に置く
import { type ChildProcess, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectFile } from "./project-file.ts";
import { type Thread, ThreadFiles } from "./thread-files.ts";

const BIN = dirname(fileURLToPath(import.meta.url));
// host_terminals の待ちの上限。host の一覧と、動いている thread の terminal の数だけの様子の読み取りにかかる時間より十分長くする
const HOST_TIMEOUT_MS = 10000;

// host_terminals・host_events が JSON で出す terminal の様子。中身は state.js が読む
export type Terminals = unknown[];
// state.js の rowsOf の 1 行。terminal は動いている terminal の様子（無ければ null）
export type Row = { thread: Thread; terminal: { address: string; status?: unknown } | null; group: string; summary: string };

// _host.sh の関数を bash で呼ぶ子のプロセス。host のコマンド（hc など）まで含めて止められるよう、プロセスのまとまりを分ける
export function spawnHost(fn: string, args: string[]) {
  return spawn("bash", ["-c", `source "$0" && ${fn} "$@"`, join(BIN, "_host.sh"), ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

export function stopHost(child: ChildProcess): void {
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

// 読めなかったときは、誤った一覧を出さないよう理由の 1 行を返す（呼び出し側が stderr に出して 1 で終わる）
export async function readListing(
  project: string,
): Promise<{ ok: true; threads: Thread[]; terminals: Terminals; umbrella: string } | { ok: false; error: string }> {
  const files = new ThreadFiles(project);
  try {
    await files.loadAll();
  } catch (e) {
    return { ok: false, error: `threads/ を読めません: ${(e as Error).message}` };
  }
  const projectFile = new ProjectFile(project);
  await projectFile.refresh();
  const error = files.errors()[0] ?? projectFile.error;
  if (error) return { ok: false, error: `読めないファイルがあります: ${error}` };
  const threads = files.threads();
  try {
    return { ok: true, threads, terminals: await terminalsOf(threads), umbrella: projectFile.umbrella };
  } catch (e) {
    return { ok: false, error: `thread の terminal の様子を host から読めませんでした: ${(e as Error).message}` };
  }
}
