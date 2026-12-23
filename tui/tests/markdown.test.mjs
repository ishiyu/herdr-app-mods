import { test } from "node:test";
import assert from "node:assert/strict";
import { Chalk } from "chalk";
import { stripVTControlCharacters } from "node:util";
import { renderMarkdown, columnWidths } from "../src/lib/markdown.mjs";
import { widthOf } from "../src/lib/text.mjs";

const plain = new Chalk({ level: 0 });

const QUESTION = `# t001 の質問: 一覧をどこに置くか

<!-- 雛形の説明。出さない -->
## 決まっていないこと

右に置くか、浮かべるか。\`rex split\` を使う。

## 選択肢

### A: 右に置く
- 速い
- 長い行は**折り返す**ので、幅の狭い pane でも読める

### B: 浮かべる

## 推奨が成り立つ条件

| 条件 | 確かめたか | 崩れたら |
|---|---|---|
| rex の pane で動く | 確かめた | B |

## 推奨

A。理由。

\`\`\`
code block
\`\`\`
`;

test("見出しは下に線を引き、<!-- --> は出さず、推奨の選択肢に印を付ける", () => {
  const lines = renderMarkdown(QUESTION, 40, ["A"], plain);
  assert.equal(lines[0], "t001 の質問: 一覧をどこに置くか");
  assert.equal(lines[1], "─".repeat(40));
  assert.ok(!lines.some((l) => l.includes("雛形")));
  assert.ok(lines.includes("A: 右に置く  推奨 "));
  assert.ok(lines.includes("B: 浮かべる"));
  assert.ok(lines.includes("• 速い"));
  // コードブロックは 2 桁下げる
  assert.ok(lines.includes("  code block"));
  // インラインコードの記号は落とす
  assert.ok(lines.join("").includes("浮かべるか。rex split を使う。"));
});

test("どの行も幅に収まり、箇条書きの続きの行は字下げする", () => {
  const lines = renderMarkdown(QUESTION, 24, ["A"], plain);
  for (const l of lines) assert.ok(widthOf(l) <= 24, `幅を超えた: ${l}`);
  const at = lines.findIndex((l) => l.startsWith("• 長い行は"));
  assert.ok(at > 0);
  assert.ok(lines[at + 1].startsWith("  "));
});

test("表は日本語の幅を数えて桁をそろえる", () => {
  const lines = renderMarkdown(QUESTION, 60, [], plain);
  const header = lines.find((l) => l.startsWith("条件"));
  const row = lines.find((l) => l.startsWith("rex の pane"));
  assert.ok(header && row);
  assert.ok(header.includes("│"));
  assert.equal(widthOf(header.slice(0, header.indexOf("│"))), widthOf(row.slice(0, row.indexOf("│"))));
});

test("表が幅に入らなければ広い列を削ってセルの中で折る", () => {
  assert.deepEqual(columnWidths([["ああああああ", "b"], ["c", "d"]], 9), [5, 1]);
  assert.equal(columnWidths([["aaaa", "bbbb", "cccc"]], 10), null);
  const lines = renderMarkdown("| 長い見出しの列 | x |\n|---|---|\n| とても長いセルの中身です | y |", 16, [], plain);
  for (const l of lines) assert.ok(widthOf(l) <= 16, `幅を超えた: ${l}`);
});

test("色を付けても文字は同じ", () => {
  const colored = renderMarkdown(QUESTION, 40, ["A"], new Chalk({ level: 1 }));
  assert.deepEqual(colored.map((l) => stripVTControlCharacters(l)), renderMarkdown(QUESTION, 40, ["A"], plain));
});
