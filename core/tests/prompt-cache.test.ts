// prompt cache の寿命の前提と、最後の要求の cache の寿命（src/lib/agent/claude-code/prompt-cache.ts）。見張り・補助を通した使われ方は
// tests/run.sh の test_keepalive_*・test_thread_keepalive_*
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastRequestCacheOf } from "../src/lib/agent/claude-code/prompt-cache.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "prompt-cache-"));
});

// 会話の記録を置いてパスを返す
function transcript(lines: unknown[]): string {
  const file = join(dir, "transcript.jsonl");
  writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n");
  return file;
}
const request = (ttl: string, extra = {}) => ({
  type: "api-request",
  cacheControl: [{ value: { type: "ephemeral", ttl: "1h", scope: "global" } }, { value: { type: "ephemeral", ttl } }],
  ...extra,
});
const answer = (extra = {}) => ({ type: "assistant", message: { model: "claude-opus-5-5" }, ...extra });

test("lastRequestCacheOf は本体の会話の最後の要求の、最後の cacheControl の寿命と、最後の応答が API のエラーかを返す", () => {
  // subagent の要求・応答と書きかけの行は数えない
  const file = transcript([
    request("5m"),
    answer({ isApiErrorMessage: true }),
    request("1h"),
    answer(),
    request("5m", { isSidechain: true }),
    answer({ isSidechain: true, isApiErrorMessage: true }),
    '{"type":"api-request","cacheControl":[{"value":{"ttl":"5m"',
  ]);
  assert.deepEqual(lastRequestCacheOf(file), { ttl: "1h", apiError: false });
  assert.deepEqual(lastRequestCacheOf(transcript([request("1h"), answer(), request("5m")])), { ttl: "5m", apiError: false });
  assert.deepEqual(lastRequestCacheOf(transcript([request("1h"), answer({ isApiErrorMessage: true })])), { ttl: "1h", apiError: true });
  // 要求の行が無い・寿命が書かれていないときは unknown
  assert.deepEqual(lastRequestCacheOf(transcript([answer()])), { ttl: "unknown", apiError: false });
  assert.deepEqual(lastRequestCacheOf(transcript([{ type: "api-request" }, answer()])), { ttl: "unknown", apiError: false });
  assert.equal(lastRequestCacheOf(join(dir, "none.jsonl")), null);
  // jq の .cacheControl[]? と同じく、オブジェクトなら値を並べた最後
  const keyed = { type: "api-request", cacheControl: { a: { value: { ttl: "1h" } }, b: { value: { ttl: "5m" } } } };
  assert.deepEqual(lastRequestCacheOf(transcript([keyed, answer()])), { ttl: "5m", apiError: false });
});
