import { test } from "node:test";
import assert from "node:assert/strict";
import * as ed from "../src/lib/editor.mjs";
import { truncate, padEnd, wrapPlain, widthOf } from "../src/lib/text.mjs";

test("確定した日本語をカーソルの位置に差し込み、Backspace は 1 文字ずつ消す", () => {
  let e = ed.emptyEditor("A。");
  e = ed.insert(e, "日本語");
  assert.deepEqual(e, { value: "A。日本語", cursor: 5 });
  e = ed.left(e);
  e = ed.insert(e, "の");
  assert.deepEqual(e, { value: "A。日本の語", cursor: 5 });
  e = ed.backspace(e);
  assert.deepEqual(e, { value: "A。日本語", cursor: 4 });
});

test("絵文字や結合文字の途中でカーソルを止めない", () => {
  let e = ed.emptyEditor("a👍🏽b");
  e = ed.left(e);
  e = ed.left(e);
  assert.equal(e.cursor, 1);
  e = ed.deleteForward(e);
  assert.equal(e.value, "ab");
});

test("貼り付けの改行は \\n にそろえる", () => {
  assert.equal(ed.insert(ed.emptyEditor(), "a\r\nb\rc").value, "a\nb\nc");
});

test("折った行と、カーソルの行・桁を表示幅で数える（日本語は 2 桁）", () => {
  // 幅 7 なら 6 桁で折る（行末にカーソルの 1 桁を残す）
  const { rows, row, col } = ed.caretOf("あいうえお", 5, 7);
  assert.deepEqual(rows.map((r) => r.text), ["あいう", "えお"]);
  assert.equal(row, 1);
  assert.equal(col, 4);
  // 折り目ちょうどは次の行の頭
  assert.deepEqual(ed.caretOf("あいうえお", 3, 7).row, 1);
  assert.deepEqual(ed.caretOf("あいうえお", 3, 7).col, 0);
  // 改行の直後は次の行の頭
  assert.deepEqual(ed.caretOf("ab\n", 3, 10), { rows: ed.layoutRows("ab\n", 10), row: 1, col: 0 });
});

test("上下は折った行を移り、桁は今の桁を超えない位置にする", () => {
  const e = { value: "abcd\nあい", cursor: 3 };
  assert.equal(ed.down(e, 20).cursor, 6); // 3 桁目 → 「あ」の後ろ（2 桁）
  assert.equal(ed.up({ value: "abcd\nあい", cursor: 7 }, 20).cursor, 4);
  assert.equal(ed.up({ value: "abc", cursor: 2 }, 20).cursor, 0);
  assert.equal(ed.down({ value: "abc", cursor: 1 }, 20).cursor, 3);
});

test("行頭・行末は論理行（改行で区切った行）で動く", () => {
  const e = { value: "ab\ncde\nf", cursor: 4 };
  assert.equal(ed.lineStart(e).cursor, 3);
  assert.equal(ed.lineEnd(e).cursor, 6);
});

test("表示幅で切り詰め・埋め・折る", () => {
  assert.equal(truncate("あいうえお", 6), "あい…");
  assert.equal(widthOf(padEnd("あ", 5)), 5);
  assert.deepEqual(wrapPlain("あいうabc", 4), ["あい", "うab", "c"]);
});
