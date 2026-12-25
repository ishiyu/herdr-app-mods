// Claude Code の auto-memory の索引の置き場（src/lib/agent/claude-code/auto-memory.ts）。prompt に書く索引のパスは
// tests/render-prompt.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryDirNameOf } from "../src/lib/agent/claude-code/auto-memory.ts";

test("索引のフォルダの名前は、英数字以外を 1 字ずつ - にする。サロゲートのペアの字も 1 字", () => {
  assert.equal(memoryDirNameOf("/Users/a.b_c=1/日本語🎉"), "-Users-a-b-c-1-----");
});
