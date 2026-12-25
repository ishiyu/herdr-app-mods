// 中核の外（host/・agent/・monitor/）に置いた実装を、そのフォルダの登録ファイルから読み込む。中核のコードに実装の名前を
// 書かずに済ませるため。登録ファイルは [{ "name": <名前>, "module": <登録ファイルのフォルダからの相対のパス> }] を、使う候補の順に並べる。
// 中核の関数（host.ts の host* など）は同期なので、Bun の同期の require で読む（文字列のパスの .ts を同期で読める）
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(import.meta.url);

export type RegisteredEntry = { name: string; module: string };

// 登録ファイル（repo の直下からの相対のパス）の並び。module は絶対パスにして返す。形が違えば、登録ファイルのパスと理由を入れて投げる
export function registeredEntries(registry: string): RegisteredEntry[] {
  const path = join(REPO_ROOT, registry);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`登録ファイル ${path} を読めません: ${(e as Error).message}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`登録ファイル ${path} が配列ではありません`);
  if (parsed.length === 0) throw new Error(`登録ファイル ${path} に実装が 1 つもありません`);
  return parsed.map((entry: unknown, i) => {
    const { name, module } = (entry ?? {}) as { name?: unknown; module?: unknown };
    if (typeof name !== "string") throw new Error(`登録ファイル ${path} の ${i} 番目の name が文字列ではありません`);
    if (typeof module !== "string") throw new Error(`登録ファイル ${path} の ${name} の module が文字列ではありません`);
    return { name, module: join(dirname(path), module) };
  });
}

// 登録ファイルの、name の実装（省けば先頭の実装）の default の export。読み込んだ値の形は確かめない（呼び出し側の T と、
// 実装の側の satisfies で守る）。見つからなければ、ほかの実装に倒さずに投げる
export function loadRegistered<T>(registry: string, name?: string): T {
  const entries = registeredEntries(registry);
  const entry = name === undefined ? entries[0] : entries.find((e) => e.name === name);
  if (entry === undefined) throw new Error(`登録ファイル ${join(REPO_ROOT, registry)} に ${name} がありません`);
  return defaultOf<T>(registry, entry);
}

export type EachRegistered<T> = { name: string; impl: T } | { name: string; error: string };

// 登録ファイルの全部の実装を、登録の順に名前と組にして返す（monitor/monitors.json のように、先頭の 1 つでなく登録した全部を使う
// 登録ファイルのため）。1 つの読み込み（require の失敗・default の export が無い）が投げても、その実装だけを { name, error } にして
// 残りを読む（1 つの実装の誤りで、関係の無いほかの実装まで使えなくならないように）。登録ファイルそのものの誤りは全体で投げる
export function loadEachRegistered<T>(registry: string): EachRegistered<T>[] {
  return registeredEntries(registry).map((entry) => {
    try {
      return { name: entry.name, impl: defaultOf<T>(registry, entry) };
    } catch (e) {
      return { name: entry.name, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

function defaultOf<T>(registry: string, entry: RegisteredEntry): T {
  const loaded = require(entry.module) as { default?: unknown };
  if (loaded.default === undefined) {
    throw new Error(`登録ファイル ${join(REPO_ROOT, registry)} の ${entry.name}（${entry.module}）に default の export がありません`);
  }
  return loaded.default as T;
}
