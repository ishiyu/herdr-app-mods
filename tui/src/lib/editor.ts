// 回答欄（複数行の入力欄）の編集。状態は { value, cursor } で、cursor は value の中の位置（UTF-16 の単位。JS の length と同じ）。
// cursor はいつも書記素の境目に置く（日本語・絵文字の途中で止めない）。
// 日本語の変換（IME）は terminal（rex）が受け持ち、確定した文字だけが届くので、ここでは届いた文字列をそのまま差し込む。
// 変換中の文字は terminal が本物のカーソルの位置に描くので、画面の側は caretOf の位置にカーソルを置く（Ink の useCursor）

import { graphemes, widthOf } from "./text.ts";

export type Editor = { value: string; cursor: number };
// 折った 1 行。start・end は value の中の位置
export type Row = { start: number; end: number; text: string };

export function emptyEditor(value = ""): Editor {
  return { value, cursor: value.length };
}

// 貼り付け・確定した文字を差し込む。改行は \r\n と \r を \n にそろえる
export function insert(ed: Editor, text: string): Editor {
  const t = text.replace(/\r\n?/g, "\n");
  return { value: ed.value.slice(0, ed.cursor) + t + ed.value.slice(ed.cursor), cursor: ed.cursor + t.length };
}

// cursor の直前の書記素の始まり
function prevBoundary(value: string, cursor: number): number {
  const before = graphemes(value.slice(0, cursor));
  return before.length ? cursor - before[before.length - 1].length : 0;
}

// cursor の直後の書記素の終わり
function nextBoundary(value: string, cursor: number): number {
  const after = graphemes(value.slice(cursor));
  return after.length ? cursor + after[0].length : cursor;
}

export function backspace(ed: Editor): Editor {
  const at = prevBoundary(ed.value, ed.cursor);
  return { value: ed.value.slice(0, at) + ed.value.slice(ed.cursor), cursor: at };
}

export function deleteForward(ed: Editor): Editor {
  const at = nextBoundary(ed.value, ed.cursor);
  return { value: ed.value.slice(0, ed.cursor) + ed.value.slice(at), cursor: ed.cursor };
}

export function left(ed: Editor): Editor {
  return { ...ed, cursor: prevBoundary(ed.value, ed.cursor) };
}

export function right(ed: Editor): Editor {
  return { ...ed, cursor: nextBoundary(ed.value, ed.cursor) };
}

// 論理行（改行で区切った行）の頭と末尾
export function lineStart(ed: Editor): Editor {
  return { ...ed, cursor: ed.value.lastIndexOf("\n", ed.cursor - 1) + 1 };
}

export function lineEnd(ed: Editor): Editor {
  const at = ed.value.indexOf("\n", ed.cursor);
  return { ...ed, cursor: at < 0 ? ed.value.length : at };
}

// value を表示幅 width の行に折る。[{ start, end, text }]（start・end は value の中の位置）を返す。
// 行末にカーソルを置く 1 桁を残すため、width - 1 桁で折る
export function layoutRows(value: string, width: number): Row[] {
  const limit = Math.max(1, width - 1);
  const rows: Row[] = [];
  let offset = 0;
  for (const line of value.split("\n")) {
    let start = offset;
    let text = "";
    let used = 0;
    let pos = offset;
    for (const g of graphemes(line)) {
      const w = widthOf(g);
      if (used + w > limit && text !== "") {
        rows.push({ start, end: pos, text });
        start = pos;
        text = "";
        used = 0;
      }
      text += g;
      used += w;
      pos += g.length;
    }
    rows.push({ start, end: pos, text });
    offset = pos + 1;
  }
  return rows;
}

// カーソルが何行目（折った行）の何桁目にあるか。折り目ちょうどの位置は次の行の頭に置く
export function caretOf(value: string, cursor: number, width: number): { rows: Row[]; row: number; col: number } {
  const rows = layoutRows(value, width);
  let row = rows.findIndex((r, i) => cursor >= r.start && cursor <= r.end && !(cursor === r.end && rows[i + 1]?.start === cursor));
  if (row < 0) row = rows.length - 1;
  return { rows, row, col: widthOf(value.slice(rows[row].start, cursor)) };
}

// 折った行の上下へ動く。桁は今の桁を超えない最も近い位置にする
function vertical(ed: Editor, width: number, delta: number): Editor {
  const { rows, row, col } = caretOf(ed.value, ed.cursor, width);
  const target = rows[row + delta];
  if (!target) return { ...ed, cursor: delta < 0 ? 0 : ed.value.length };
  let pos = target.start;
  let used = 0;
  for (const g of graphemes(target.text)) {
    const w = widthOf(g);
    if (used + w > col) break;
    used += w;
    pos += g.length;
  }
  return { ...ed, cursor: pos };
}

export function up(ed: Editor, width: number): Editor {
  return vertical(ed, width, -1);
}

export function down(ed: Editor, width: number): Editor {
  return vertical(ed, width, 1);
}
