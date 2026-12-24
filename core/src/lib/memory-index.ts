// project memory の索引（memory/MEMORY.md）の読み方と、整理に使うファイルの名前。_lib.sh の SUMMARY_MAX_CHARS・MEMORY_INDEX_JQ・
// MEMORY_CANDIDATES_FILE・MEMORY_TIDIED_FILE・memory_index_entries の写しで、handoff を移すまで bash の側も残る。
// jq の版と同じ結果にするため、jq の正規表現の \s は Unicode の White_Space（U+3000・U+0085 を含み U+FEFF を含まない）として
// \p{White_Space} で書き、文字数は jq の length と同じくコードポイントで数える
import { readFileSync } from "node:fs";

// 索引の 1 行の要約の上限の文字数。handoff と memory が数える
export const SUMMARY_MAX_CHARS = 120;
// memory の整理の候補のファイルの名前（project のフォルダの中）。handoff が起動した thread が書き、memory が読む
export const MEMORY_CANDIDATES_FILE = "memory-cleanup.md";
// 前の memory の整理を終えた時点の索引の行数を書くファイルの名前（project のフォルダの中）。handoff と memory apply が書く
export const MEMORY_TIDIED_FILE = "memory-tidied";

export type IndexEntry = { prefix: string; link: string; rest: string };

// 行は改行を含まないので、. が \r や U+2028 にも当たるよう s を付ける（jq の . は \n のほかすべてに当たる）
const ENTRY = /^(?<prefix>\p{White_Space}*- \[.*?\]\((?<link>[^)]*)\))(?<rest>.*)$/su;
const SUMMARY_HEAD = /^\p{White_Space}*(—\p{White_Space}*)?/u;
const TRAILING_SPACE = /\p{White_Space}+$/u;

// jq の -R と同じく \n で行に分ける。最後の行に改行が無くても 1 行にし、末尾の改行の後に空の行を作らない。\r は残す
export function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// 索引の行（`- [題名](<名前>.md) — <要約>`）を読む。索引の行でなければ null
export function indexEntry(line: string): IndexEntry | null {
  const groups = ENTRY.exec(line)?.groups;
  if (groups === undefined) return null;
  return { prefix: groups.prefix, link: groups.link, rest: groups.rest };
}

// 索引の行の rest から、先頭の — と前後の空白を除いた要約。題名とリンクは数えない
export function summaryOf(rest: string): string {
  return rest.replace(SUMMARY_HEAD, "").replace(TRAILING_SPACE, "");
}

// jq の length と同じく、コードポイントで数える（string の length は UTF-16 の単位）
export function countChars(text: string): number {
  return [...text].length;
}

// 索引のファイルの、索引の行の数
export function memoryIndexEntries(indexPath: string): number {
  return splitLines(readFileSync(indexPath, "utf8")).filter((line) => indexEntry(line) !== null).length;
}
