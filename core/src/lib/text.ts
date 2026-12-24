// bash の [[:space:]]（macOS の UTF-8 の locale）に入らない字。bash から移したコマンドで、空白だけの文字列の判定を前の版とそろえる。
// JavaScript の \s と違い U+FEFF を含まない
const NOT_SPACE = /[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

// 空か、bash の [[:space:]] に入る字（全角の空白 U+3000 を含む）だけでできている
export function isBlank(text: string): boolean {
  return !NOT_SPACE.test(text);
}
