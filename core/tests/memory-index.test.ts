// project memory の索引の読み方（src/lib/memory-index.ts）。期待値は _lib.sh の MEMORY_INDEX_JQ と memory_index_entries を
// jq 1.7.1 で同じ入力に流した結果。memory を通した振る舞いは tests/run.sh の test_memory_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countChars, indexEntry, memoryIndexEntries, splitLines, summaryOf } from "../src/lib/memory-index.ts";

test("jq の -R と同じく \\n で行に分け、末尾の改行の後に空の行を作らず、\\r を残す", () => {
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("a"), ["a"]);
  assert.deepEqual(splitLines("a\n"), ["a"]);
  assert.deepEqual(splitLines("a\n\n"), ["a", ""]);
  assert.deepEqual(splitLines("a\r\nb"), ["a\r", "b"]);
});

// [行, entry, summary_of, summary_of | length]
const CASES: [string, { prefix: string; link: string; rest: string } | null, string | null, number | null][] = [
  ["# 索引", null, null, null],
  ["- [a](a.md) — x\r", { prefix: "- [a](a.md)", link: "a.md", rest: " — x\r" }, "x", 1],
  // jq の \s は U+3000 と U+0085 を含む
  [
    "\u3000- [b](b.md)\u0085—\u3000y\u3000",
    { prefix: "\u3000- [b](b.md)", link: "b.md", rest: "\u0085—\u3000y\u3000" },
    "y",
    1,
  ],
  // jq の \s は U+FEFF を含まない（JavaScript の \s は含む）
  [
    "  - [c](c.md) —\ufeffz\ufeff",
    { prefix: "  - [c](c.md)", link: "c.md", rest: " —\ufeffz\ufeff" },
    "\ufeffz\ufeff",
    3,
  ],
  ["- [d] (d.md) — no", null, null, null],
  [" - [e](e).md) — f", { prefix: " - [e](e)", link: "e", rest: ".md) — f" }, ".md) — f", 8],
  // 文字数はコードポイントで数える（😀 は UTF-16 では 2 単位）
  ["- [絵](g.md) — 😀あ", { prefix: "- [絵](g.md)", link: "g.md", rest: " — 😀あ" }, "😀あ", 2],
  ["- [h](h.md)", { prefix: "- [h](h.md)", link: "h.md", rest: "" }, "", 0],
  // jq の . は U+2028 にも当たる
  ["- [i](i.md) — \u2028", { prefix: "- [i](i.md)", link: "i.md", rest: " — \u2028" }, "", 0],
  ["説明", null, null, null],
];

test("索引の行の読み方と要約の数え方が jq の版と同じ", () => {
  for (const [line, entry, summary, chars] of CASES) {
    const got = indexEntry(line);
    assert.deepEqual(got, entry, JSON.stringify(line));
    if (got === null) continue;
    assert.equal(summaryOf(got.rest), summary, JSON.stringify(line));
    assert.equal(countChars(summaryOf(got.rest)), chars, JSON.stringify(line));
  }
});

test("索引のファイルの、索引の行の数を数える（最後の行に改行が無くても数える）", () => {
  const path = join(mkdtempSync(join(tmpdir(), "memory-index-")), "MEMORY.md");
  writeFileSync(path, CASES.map(([line]) => line).join("\n"));
  assert.equal(memoryIndexEntries(path), 7);
  writeFileSync(path, "- [a](a.md) — x");
  assert.equal(memoryIndexEntries(path), 1);
});
