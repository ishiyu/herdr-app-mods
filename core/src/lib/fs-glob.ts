// bash の glob・[[ -d ]]・[[ -f ]] と同じく、無い・読めない所を黙って飛ばしてフォルダとファイルを調べる。
// ほかの repo の project のように、読めないものがあっても止めずに探して回る所が使う
import { readdirSync, statSync } from "node:fs";

// bash の glob と同じく、無い・フォルダでない・読めない所は黙って飛ばす
const UNREACHABLE = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"]);

function unreachable(e: unknown): boolean {
  return UNREACHABLE.has((e as NodeJS.ErrnoException).code ?? "");
}

// フォルダの中の名前。bash の * と同じく、. で始まる名前を拾わない
export function visibleNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.startsWith("."));
  } catch (e) {
    if (unreachable(e)) return [];
    throw e;
  }
}

// bash の [[ -f ]] と同じく、symlink の先がファイルでよい。調べられないもの（UNREACHABLE）は黙ってファイルでないとみなす
export function isReachableFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    if (unreachable(e)) return false;
    throw e;
  }
}

// bash の [[ -d ]] と同じく、symlink の先がフォルダでよい
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (e) {
    if (unreachable(e)) return false;
    throw e;
  }
}
