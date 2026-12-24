// project のフォルダの project.json を読む関数と、引数の検査・決まった置き場のファイルの有無を調べる関数。TS のコマンドが使う
import { readFileSync, statSync } from "node:fs";

export type ProjectConfig = Record<string, unknown>;

// 無い・途中がフォルダでないものだけをファイルでないとみなし、ほかの失敗（権限が無いなど）は投げる。有無を確かめられないものを
// 「無い」と読んで usage や別の扱いに進まず、理由を出して止めるため。ほかの repo の project を探して回る所は、読めないものを
// 黙って飛ばす find-projects.ts の isReachableFile を使う
export function isFileOrThrow(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

export function readProjectConfig(path: string): ProjectConfig {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} が JSON のオブジェクトではありません`);
  }
  return value as ProjectConfig;
}
