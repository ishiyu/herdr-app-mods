// 画面の 1 行を組み立てるための、表示幅（terminal の桁数）の計算。日本語は 1 文字 2 桁になるので、JS の length ではなく
// string-width で数える。色を付ける前の素の文字列に使う（色の付いた文字列の切り詰めは Ink が行う）

import stringWidth from "string-width";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// 書記素（結合文字や絵文字の並びを 1 つと数えた文字）に分ける。カーソルを 1 文字ずつ動かすとき、
// サロゲートペアや結合文字の途中で止めないため
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

export function widthOf(text: string): number {
  return stringWidth(text);
}

// 表示幅が width を超えるなら末尾を「…」にして収める
export function truncate(text: string, width: number): string {
  if (width <= 0) return "";
  if (stringWidth(text) <= width) return text;
  let out = "";
  let used = 0;
  for (const g of graphemes(text)) {
    const w = stringWidth(g);
    if (used + w > width - 1) break;
    out += g;
    used += w;
  }
  return `${out}…`;
}

// 表示幅が width になるまで右に空白を足す（超えていれば切り詰める）
export function padEnd(text: string, width: number): string {
  const t = truncate(text, width);
  return t + " ".repeat(Math.max(0, width - stringWidth(t)));
}

// 素の文字列を表示幅 width ごとの行に折る。語の境目は見ない（日本語は語の間に空白が無いので、文字で折る）
export function wrapPlain(text: string, width: number): string[] {
  if (width <= 0) return [text];
  const lines: string[] = [];
  let line = "";
  let used = 0;
  for (const g of graphemes(text)) {
    const w = stringWidth(g);
    if (used + w > width && line !== "") {
      lines.push(line);
      line = "";
      used = 0;
    }
    line += g;
    used += w;
  }
  lines.push(line);
  return lines;
}
