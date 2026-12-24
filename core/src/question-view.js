// 一覧の質問の画面で、question.md の Markdown を描き分けるための、herdr に依存しない部分。node のテストから読む。
// 型は JSDoc で書く（mod の QuickJS が読むので TS にしない）。次の行の指示で、core/tsconfig.json の include に入れた
// このファイルの中身も、tsc が型の通りかを確かめる
// @ts-check

import { choicesOf } from "./answer.js";

/** @typedef {{ start: number, end: number }} TextRange 文の中の位置（UTF-16 の単位、end は含まない） */
/** @typedef {{ heading: string | null, level: number, body: string }} Section */

// <!-- --> とフェンスのコードブロック（``` か ~~~）を、同じ長さの空白に替えた文を返す。位置（UTF-16 の単位）は元の文と同じなので、
// 見出しやインラインコードを探した位置をそのまま元の文に当てられる。改行は残す
// 1 文字ずつの置き換え（replace(/[^\n]/g, …)）は、mod の JS（QuickJS）では長い文書で描画の時間の上限に当たるので、行ごとに repeat で作る
/**
 * @param {string} text
 * @returns {string}
 */
function maskCode(text) {
  /** @param {string} s */
  const blank = (s) => s.split("\n").map((line) => " ".repeat(line.length)).join("\n");
  const noComments = text.includes("<!--") ? text.replace(/<!--[\s\S]*?(?:-->|$)/g, blank) : text;
  if (!/^ {0,3}(?:```|~~~)/m.test(noComments)) return noComments;
  /** @type {string | null} */
  let fence = null;
  return noComments.split("\n").map((line) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (!m) return line;
      fence = m[1];
      return " ".repeat(line.length);
    }
    // 閉じるのは、開いたのと同じ記号で、同じ数以上が並び、後ろに何も無い行
    if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
    return " ".repeat(line.length);
  }).join("\n");
}

// 本文を「#」「##」の見出しで節に分ける。[{ heading: 見出しの行 | null, level: 1 | 2 | 0, body: 見出しの下の文 }] を返す。
// 一覧はこの見出しを下に線を引いた枠で描く（TextView の見出しには線を引く手段が無い）。最初の見出しより前の文は heading が null の節になる。
// コードブロックと <!-- --> の中の「#」は見出しにしない。本文の前後の空行は落とす
/**
 * @param {unknown} text
 * @returns {Section[]}
 */
export function sectionsOf(text) {
  if (typeof text !== "string") return [];
  const lines = text.split("\n");
  const masked = maskCode(text).split("\n");
  /** @type {Section[]} */
  const sections = [];
  /** @type {{ heading: string | null, level: number, lines: string[] }} */
  let current = { heading: null, level: 0, lines: [] };
  const push = () => {
    const body = current.lines.join("\n").replace(/^\s*\n/, "").trimEnd();
    if (current.heading !== null || body !== "") sections.push({ heading: current.heading, level: current.level, body });
  };
  lines.forEach((line, i) => {
    const m = /^ {0,3}(#{1,2})(?:[ \t]|$)/.exec(masked[i]);
    if (!m) {
      current.lines.push(line);
      return;
    }
    push();
    current = { heading: line.trim(), level: m[1].length, lines: [] };
  });
  push();
  return sections;
}

// 「## 推奨」の最初の行が勧める選択肢の記号を返す（「A。…」「**A**。…」「A と C（…）」「B・C。」→ ["A"]・["A", "C"]・["B", "C"]）。
// 質問の選択肢（choicesOf）に無い記号と、記号で始まらない行（「1A・2A」「推奨は無い」など、複数の問いをまとめたもの）は空
/**
 * @param {unknown} text
 * @returns {string[]}
 */
export function recommendedOf(text) {
  if (typeof text !== "string" || !/^ {0,3}##\s+推奨/m.test(text)) return [];
  const lines = maskCode(text).split("\n");
  const at = lines.findIndex((line) => /^ {0,3}##\s+推奨\s*#*\s*$/.test(line));
  if (at < 0) return [];
  const first = lines.slice(at + 1).find((line) => line.trim() !== "");
  if (first === undefined || /^ {0,3}#/.test(first)) return [];
  const lead = /^(?:[-*]\s+)?(?:\*\*)?[A-Z](?![A-Za-z0-9])(?:(?:\*\*)?\s*(?:・|と|、|,|，|\+)\s*(?:\*\*)?[A-Z](?![A-Za-z0-9]))*/.exec(first.trim());
  if (!lead) return [];
  const keys = choicesOf(text).map((c) => c.key);
  return [...new Set(lead[0].match(/[A-Z]/g))].filter((key) => keys.includes(key));
}

// 選択肢の見出し「### A: <案の名前>」のうち、keys の記号のものの位置を [{ start, end }]（UTF-16 の単位）で返す。記号から名前の終わりまで。
// 同じ記号は最初のものだけ（choicesOf と同じ）。推奨の選択肢の見出しに背景を塗るのに使う
/**
 * @param {unknown} text
 * @param {string[]} keys
 * @returns {TextRange[]}
 */
export function choiceHeadingRanges(text, keys) {
  if (typeof text !== "string" || keys.length === 0) return [];
  /** @type {TextRange[]} */
  const ranges = [];
  const seen = new Set();
  let offset = 0;
  for (const line of maskCode(text).split("\n")) {
    const m = /^(\s*###\s+)([A-Z])(\s*[:：].*?)\s*#*\s*$/.exec(line);
    if (m && !seen.has(m[2])) {
      seen.add(m[2]);
      if (keys.includes(m[2])) ranges.push({ start: offset + m[1].length, end: offset + m[1].length + 1 + m[3].length });
    }
    offset += line.length + 1;
  }
  return ranges;
}

// インラインコード（`…`）の中身の位置を [{ start, end }]（UTF-16 の単位、end は含まない）で返す。TextView.highlight_range に渡して
// 背景を塗る。TextView はインラインコードに theme の hover の色を敷くが、暗い theme では地の色とほとんど変わらず、UI の字体が等幅なので
// 本文と見分けられないため。コードブロックと <!-- --> の中、「\`」は数えない。閉じる記号が無いもの・空行をまたぐものはコードにしない
/**
 * @param {unknown} text
 * @returns {TextRange[]}
 */
export function inlineCodeRanges(text) {
  if (typeof text !== "string") return [];
  const s = maskCode(text);
  /** @type {TextRange[]} */
  const ranges = [];
  // 1 文字ずつ見ると、mod の JS（QuickJS）では長い文書で描画の時間の上限に当たるので、正規表現で「\」と「`」の並びへ飛ぶ
  const marks = /\\[\s\S]|`+/g;
  const runs = /`+/g;
  let m;
  while ((m = marks.exec(s)) !== null) {
    if (m[0][0] === "\\") continue;
    const start = m.index + m[0].length;
    // 開いたのと同じ数の「`」がちょうど並ぶところで閉じる（CommonMark）
    runs.lastIndex = start;
    /** @type {number | null} */
    let close = null;
    for (let r; (r = runs.exec(s)) !== null;) {
      if (r[0].length === m[0].length) {
        close = r.index;
        break;
      }
    }
    if (close === null || /\n[ \t]*\n/.test(s.slice(start, close))) continue;
    if (close > start) ranges.push({ start, end: close });
    marks.lastIndex = close + m[0].length;
  }
  return ranges;
}
