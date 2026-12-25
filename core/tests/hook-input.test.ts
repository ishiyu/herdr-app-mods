// claude が hook に渡す JSON の読み方（src/lib/agent/claude-code/hook-input.ts）。stdin を読む readHookInput は tests/run.sh の test_prompt_hook_*・
// test_stop_hook_* が hook を通して確かめる
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { claudeProjectDir, hookField } from "../src/lib/agent/claude-code/hook-input.ts";

const saved = process.env.CLAUDE_PROJECT_DIR;
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = saved;
});

test("hookField は無い・null・false の欄を空にする", () => {
  const input = { prompt: "続き", prompt_id: null, transcript_path: false, n: 3 };
  assert.equal(hookField(input, "prompt"), "続き");
  assert.equal(hookField(input, "prompt_id"), "");
  assert.equal(hookField(input, "transcript_path"), "");
  assert.equal(hookField(input, "missing"), "");
  assert.equal(hookField(input, "n"), "3");
});

test("claudeProjectDir は CLAUDE_PROJECT_DIR を返し、無い・空なら投げる", () => {
  process.env.CLAUDE_PROJECT_DIR = "/p/threads/t001";
  assert.equal(claudeProjectDir(), "/p/threads/t001");
  process.env.CLAUDE_PROJECT_DIR = "";
  assert.throws(() => claudeProjectDir());
  delete process.env.CLAUDE_PROJECT_DIR;
  assert.throws(() => claudeProjectDir());
});
