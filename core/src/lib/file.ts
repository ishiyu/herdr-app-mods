import { statSync } from "node:fs";

// bash の [[ -f ]] と同じく、無い・途中がフォルダでないものはファイルでないとみなす。bash から移したコマンドの引数の検査に使う
export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}
