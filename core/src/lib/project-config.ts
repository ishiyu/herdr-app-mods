// project のフォルダの project.json を読む関数。bash から移したコマンド（describe・umbrella・connectors・umbrella-status・overview）が使う
import { readFileSync, statSync } from "node:fs";

export type ProjectConfig = Record<string, unknown>;

// 前の bash の版の [[ -f ]] と同じく、無い・途中がフォルダでないものはファイルでないとみなす
export function isFile(path: string): boolean {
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
