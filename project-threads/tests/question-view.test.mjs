import { test } from "node:test";
import assert from "node:assert/strict";
import { sectionsOf } from "../question-view.js";

test("sectionsOf: 「#」「##」の見出しで節に分け、「###」は本文に残す。本文の前後の空行は落とす", () => {
  const text = "# 題\n\n前書き\n\n## 選択肢\n\n### A: 赤\n- 得るもの: 目立つ\n\n## 推奨\n\nA。\n";
  assert.deepEqual(sectionsOf(text), [
    { heading: "# 題", level: 1, body: "前書き" },
    { heading: "## 選択肢", level: 2, body: "### A: 赤\n- 得るもの: 目立つ" },
    { heading: "## 推奨", level: 2, body: "A。" },
  ]);
});

test("sectionsOf: 最初の見出しより前の文は見出しの無い節、続く見出しの間は本文が空の節", () => {
  assert.deepEqual(sectionsOf("前の文\n# 題\n## 節\n"), [
    { heading: null, level: 0, body: "前の文" },
    { heading: "# 題", level: 1, body: "" },
    { heading: "## 節", level: 2, body: "" },
  ]);
});

test("sectionsOf: コードブロックと <!-- --> の中の「#」、「#」の直後に空白の無い行は見出しにしない", () => {
  const text = "## 節\n```sh\n# コメント\n## これも\n```\n<!--\n## 例\n-->\n#タグ\n~~~\n# x\n~~~\n";
  assert.deepEqual(sectionsOf(text), [
    { heading: "## 節", level: 2, body: "```sh\n# コメント\n## これも\n```\n<!--\n## 例\n-->\n#タグ\n~~~\n# x\n~~~" },
  ]);
});

test("sectionsOf: 閉じていないコードブロックは最後まで続く。文字列でなければ空", () => {
  assert.deepEqual(sectionsOf("## 節\n```\n## 中\n"), [{ heading: "## 節", level: 2, body: "```\n## 中" }]);
  assert.deepEqual(sectionsOf(null), []);
  assert.deepEqual(sectionsOf(""), []);
});
