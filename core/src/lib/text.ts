// bash の [[:space:]]（macOS の UTF-8 の locale）に入る字。bash から移したコード（agent/claude-code/input-box.ts など）で、空白の判定を移す前の bash とそろえる。
// JavaScript の \s と違い U+FEFF を含まない
const SPACE = "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const NOT_SPACE = new RegExp(`[^${SPACE}]`, "u");
const TRAILING_SPACE = new RegExp(`[${SPACE}]+$`, "u");
const LEADING_SPACE = new RegExp(`^[${SPACE}]+`, "u");

// 空か、bash の [[:space:]] に入る字（全角の空白 U+3000 を含む）だけでできている
export function isBlank(text: string): boolean {
  return !NOT_SPACE.test(text);
}

// 末尾の bash の [[:space:]] に入る字を除く（bash の ${s%"${s##*[![:space:]]}"} と同じ）
export function trimEndSpaces(text: string): string {
  return text.replace(TRAILING_SPACE, "");
}

// 先頭の bash の [[:space:]] に入る字を除く（bash の ${s#"${s%%[![:space:]]*}"} と同じ）
export function trimStartSpaces(text: string): string {
  return text.replace(LEADING_SPACE, "");
}
