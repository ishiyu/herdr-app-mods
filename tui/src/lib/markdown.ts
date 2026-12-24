// 質問（question.md）の Markdown を、terminal の行（色の付いた文字列）の並びにする。
// mod の TextView.markdown の代わり。文字の大きさは変えられないので、見出しは太字と下の線、インラインコードは色、
// 推奨の選択肢の見出しは色と「推奨」の印で見分ける。表は日本語の幅を数えて桁をそろえ、入らなければセルの中で折る。
// 推奨の選択肢の見分けと、インラインコードの位置は、一覧の mod と同じ中核の core/src/question-view.js を使う

import { Chalk, type ChalkInstance } from "chalk";
import wrapAnsi from "wrap-ansi";
import { inlineCodeRanges } from "../../../core/src/question-view.js";
import { widthOf, wrapPlain, padEnd } from "./text.ts";

const defaultChalk = new Chalk();

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const CHOICE = /^([A-Z])\s*[:：]\s*(.*)$/;

// 強調・リンクの記号を落とした文（表の幅を数えるため）
function plainInline(text: string): string {
  return text
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/\\([\\`*_[\]|#>])/g, "$1");
}

// インラインの書式（コード・太字・リンク）に色を付ける
function styleInline(text: string, c: ChalkInstance): string {
  const codes = inlineCodeRanges(text);
  let out = "";
  let at = 0;
  const outside = (s: string) => s
    .replace(/\*\*(.+?)\*\*/g, (_m, b: string) => c.bold(b))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t: string, u: string) => `${c.underline(t)} ${c.dim(`(${u})`)}`)
    .replace(/\\([\\`*_[\]|#>])/g, "$1");
  for (const r of codes) {
    // 開く記号の「`」の並びを含めて飛ばす
    let open = r.start;
    while (open > at && text[open - 1] === "`") open--;
    let close = r.end;
    while (close < text.length && text[close] === "`") close++;
    out += outside(text.slice(at, open)) + c.cyan(text.slice(r.start, r.end));
    at = close;
  }
  return out + outside(text.slice(at));
}

function wrapStyled(text: string, width: number): string[] {
  return wrapAnsi(text, Math.max(1, width), { hard: true, trim: false }).split("\n");
}

function splitCells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((cell) => plainInline(cell.trim()));
}

// 表の列の幅。全体が width に入らなければ、いちばん広い列から 1 桁ずつ削る（4 桁まで）。それでも入らなければ null
export function columnWidths(rows: string[][], width: number): number[] | null {
  const n = Math.max(...rows.map((r) => r.length));
  const widths = Array.from({ length: n }, (_, i) => Math.max(1, ...rows.map((r) => widthOf(r[i] ?? ""))));
  const avail = width - 3 * (n - 1);
  let total = widths.reduce((a, b) => a + b, 0);
  while (total > avail) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest] <= 4) return null;
    widths[widest]--;
    total--;
  }
  return widths;
}

function renderTable(lines: string[], width: number, c: ChalkInstance): string[] {
  const rows = lines.filter((_, i) => i !== 1).map(splitCells);
  const widths = columnWidths(rows, width);
  if (widths === null) return lines.flatMap((line) => wrapStyled(line, width));
  const out: string[] = [];
  rows.forEach((row, r) => {
    const cells = widths.map((w, i) => wrapPlain(row[i] ?? "", w));
    const height = Math.max(...cells.map((x) => x.length));
    for (let k = 0; k < height; k++) {
      const text = widths.map((w, i) => padEnd(cells[i][k] ?? "", w)).join(c.dim(" │ "));
      out.push(r === 0 ? c.bold(text) : text);
    }
    if (r === 0) out.push(c.dim(widths.map((w) => "─".repeat(w)).join("─┼─")));
  });
  return out;
}

// text: question.md の中身。width: 描く幅（桁）。recommended: 推奨の選択肢の記号（question-view.js の recommendedOf）。
// 色の付いた行の配列を返す。どの行も表示幅が width 以下
export function renderMarkdown(text: string | null, width: number, recommended: string[] = [], c: ChalkInstance = defaultChalk): string[] {
  const lines = (text ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "").split("\n");
  const out: string[] = [];
  const blank = () => {
    if (out.length && out[out.length - 1] !== "") out.push("");
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1];
      for (i++; i < lines.length; i++) {
        const close = FENCE.exec(lines[i]);
        if (close && close[1][0] === mark[0] && close[1].length >= mark.length && lines[i].trim() === close[1]) break;
        for (const piece of wrapPlain(lines[i].replace(/\t/g, "  "), width - 2)) out.push(c.dim(`  ${piece}`));
      }
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      const body = heading[2];
      if (level <= 2) {
        blank();
        out.push(...wrapStyled(c.bold(styleInline(body, c)), width));
        out.push(c.dim("─".repeat(Math.max(1, width))));
        continue;
      }
      const choice = CHOICE.exec(body);
      if (choice && recommended.includes(choice[1])) {
        out.push(...wrapStyled(`${c.bold.magenta(styleInline(body, c))} ${c.inverse.magenta(" 推奨 ")}`, width));
      } else {
        out.push(...wrapStyled(c.bold(styleInline(body, c)), width));
      }
      continue;
    }
    if (line.trim().startsWith("|") && TABLE_SEPARATOR.test(lines[i + 1] ?? "")) {
      const table: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) table.push(lines[i++]);
      i--;
      out.push(...renderTable(table, width, c));
      continue;
    }
    if (RULE.test(line)) {
      out.push(c.dim("─".repeat(Math.max(1, width))));
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      for (const piece of wrapStyled(styleInline(quote[1], c), width - 2)) out.push(c.gray(`│ ${piece}`));
      continue;
    }
    const list = LIST.exec(line);
    if (list) {
      const indent = " ".repeat(list[1].replace(/\t/g, "  ").length);
      const marker = /\d/.test(list[2]) ? `${list[2]} ` : "• ";
      const lead = indent + marker;
      const pieces = wrapStyled(styleInline(list[3], c), width - widthOf(lead));
      pieces.forEach((piece, k) => out.push((k === 0 ? indent + c.gray(marker) : " ".repeat(widthOf(lead))) + piece));
      continue;
    }
    if (line.trim() === "") {
      blank();
      continue;
    }
    out.push(...wrapStyled(styleInline(line.trim(), c), width));
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}
