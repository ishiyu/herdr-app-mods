// project の thread の一覧を 1 回読む部品。pj ls（pj-ls.ts）と status（status.ts）が同じ読み方・同じ失敗の文で読む。
// thread のファイルは thread-files.ts で、project.json は project-file.ts で読み、thread が持つ terminal の様子は
// lib/host.ts の hostTerminals から 1 回取る（hc を直接呼ばない）。見出し・タブの判定は呼び出し側が state.js の rowsOf・tabOf でする。
// 読む部品（thread-files.ts・project-file.ts）が bin/ にあるので、lib/ が bin/ を import しないよう bin/ に置く
import { hostTerminals, type ListTerminal } from "../lib/host.ts";
import { ProjectFile } from "./project-file.ts";
import { type Thread, ThreadFiles } from "./thread-files.ts";

// hostTerminals の待ちの上限。host の一覧と、動いている thread の terminal の数だけの様子の読み取りにかかる時間より十分長くする
const HOST_TIMEOUT_MS = 10000;

// state.js の rowsOf の 1 行。terminal は動いている terminal の様子（無ければ null）
export type Row = { thread: Thread; terminal: { address: string; status?: unknown } | null; group: string; summary: string };

// thread が持つ terminal の番号（重なりを除く）
function addressesOf(threads: Thread[]): string[] {
  return [...new Set(threads.map((x) => x.terminal).filter((x): x is string => typeof x === "string" && x !== ""))];
}

// 読めなかったときは、誤った一覧を出さないよう理由の 1 行を返す（呼び出し側が stderr に出して 1 で終わる）
export async function readListing(
  project: string,
): Promise<{ ok: true; threads: Thread[]; terminals: ListTerminal[]; umbrella: string } | { ok: false; error: string }> {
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
  const got = await hostTerminals(addressesOf(threads), HOST_TIMEOUT_MS).catch((e: Error) => ({ ok: false as const, reason: e.message }));
  if (!got.ok) return { ok: false, error: `thread の terminal の様子を host から読めませんでした: ${got.reason}` };
  return { ok: true, threads, terminals: got.terminals, umbrella: projectFile.umbrella };
}
