// claude の会話の記録の読み方（src/lib/transcript.ts）。一時フォルダを CLAUDE_CONFIG_DIR にして記録を置く。
// report を通した使われ方は tests/run.sh の test_report_*_context_tokens*・test_report_*_input_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextTokensOf, humanInputAfter, lastApiCallEpoch, lastLineEpoch, linesContaining, transcriptOf } from "../src/lib/transcript.ts";

let config = "";
const saved = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  config = mkdtempSync(join(tmpdir(), "transcript-"));
  process.env.CLAUDE_CONFIG_DIR = config;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
});

// 会話の記録を置いてパスを返す
function transcript(session: string, lines: unknown[], folder = "-work"): string {
  mkdirSync(join(config, "projects", folder), { recursive: true });
  const file = join(config, "projects", folder, `${session}.jsonl`);
  writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n");
  return file;
}
const assistant = (input: number, creation: number, read: number, extra = {}) => ({
  type: "assistant",
  message: { usage: { input_tokens: input, cache_creation_input_tokens: creation, cache_read_input_tokens: read, output_tokens: 1 } },
  ...extra,
});

test("transcriptOf は CLAUDE_CONFIG_DIR の projects の下から会話の id で記録を探し、無ければ null", () => {
  assert.equal(transcriptOf("s1"), null);
  const file = transcript("s1", [{ type: "mode" }], "-some-folder");
  assert.equal(transcriptOf("s1"), file);
  assert.equal(transcriptOf("s2"), null);
});

test("contextTokensOf は本体の会話の最後の assistant の行の入力側の和で、subagent の行・和が 0 の行・書きかけの行を数えない", () => {
  transcript("s1", [
    assistant(2, 1000, 50000),
    assistant(2, 35031, 114809),
    { type: "user", message: { content: "x".repeat(3000) } },
    assistant(5, 500000, 0, { isSidechain: true }),
    assistant(0, 0, 0),
    '{"type":"assistant","message":{"usage":{"input_tokens":9',
  ]);
  assert.equal(contextTokensOf("s1"), 149842);
  // jq の + と同じく、無い項目は足さない。数でない項目があれば数えない
  transcript("s2", [{ type: "assistant", message: { usage: { input_tokens: 7, cache_read_input_tokens: 3 } } }]);
  assert.equal(contextTokensOf("s2"), 10);
  transcript("s3", [assistant(1, 2, 3), { type: "assistant", message: { usage: { input_tokens: "7" } } }]);
  assert.equal(contextTokensOf("s3"), 6);
  transcript("s4", [{ type: "assistant", message: { model: "x" } }]);
  assert.equal(contextTokensOf("s4"), null);
  assert.equal(contextTokensOf("none"), null);
});

test("contextTokensOf は bash の版（tail -n 50）と同じく、最後の 50 本の assistant の行だけを見る", () => {
  transcript("s1", [assistant(1, 0, 0), ...Array.from({ length: 50 }, () => ({ type: "assistant", isSidechain: true, message: {} }))]);
  assert.equal(contextTokensOf("s1"), null);
});

test("humanInputAfter はバイト数より後ろの人の入力（user の行と順番待ちから渡った入力）だけを数える", () => {
  const file = transcript("s1", [{ type: "user", message: { content: "前の入力（全角）" } }]);
  const size = Buffer.byteLength(`${JSON.stringify({ type: "user", message: { content: "前の入力（全角）" } })}\n`);
  assert.equal(humanInputAfter(file, size), "absent");
  // 1 バイト手前からは前の入力の行の終わり（改行）だけが見えるので、前の入力は数えない
  assert.equal(humanInputAfter(file, size - 1), "absent");
  assert.equal(humanInputAfter(file, 0), "found");
  // 人の入力でない行: 知らせ・見張りの延ばす入力・isMeta・subagent
  appendFileSync(
    file,
    [
      { type: "user", message: { content: "<task-notification>\n</task-notification>" } },
      { type: "user", message: { content: "[local-projects keepalive] 延ばす" } },
      { type: "user", message: { content: "[project-threads keepalive] 延ばす" } },
      { type: "user", isMeta: true, message: { content: [{ type: "text", text: "Caveat" }] } },
      { type: "user", isSidechain: true, message: { content: "subagent への指示" } },
      { type: "attachment", attachment: { type: "queued_command", prompt: "[local-projects keepalive] 延ばす" } },
      { type: "user", message: { content: [{ type: "tool_result", content: "a" }] } },
    ].map((line) => `${JSON.stringify(line)}\n`).join(""),
  );
  assert.equal(humanInputAfter(file, size), "absent");
  // 画像を添えた順番待ちの入力（本文が塊の配列）
  appendFileSync(file, `${JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: [{ type: "text", text: "続き" }, { type: "image" }] } })}\n`);
  assert.equal(humanInputAfter(file, size), "found");
});

test("humanInputAfter は記録を読めない・形が違って判定できないときに unreadable を返す", () => {
  assert.equal(humanInputAfter(join(config, "none.jsonl"), 0), "unreadable");
  const file = transcript("s1", [{ type: "user", message: "文字列の message" }]);
  assert.equal(humanInputAfter(file, 0), "unreadable");
});

test("linesContaining は断片のどれかを含む行を前から順に、last を渡せば後ろの last 行だけ返す", () => {
  const buffer = Buffer.from('a "x"\nb\nc "y" "x"\nd "y"');
  assert.deepEqual(linesContaining(buffer, ['"x"', '"y"']), ['a "x"', 'c "y" "x"', 'd "y"']);
  assert.deepEqual(linesContaining(buffer, ['"x"', '"y"'], 2), ['c "y" "x"', 'd "y"']);
  assert.deepEqual(linesContaining(buffer, ['"z"']), []);
});

// 2026-11-10T03:00:00Z からの秒数の時刻の行
const at = (seconds: number, fraction = ""): string => new Date(Date.UTC(2026, 10, 10, 3, 0, seconds)).toISOString().replace(/\.000Z$/, `${fraction}Z`);
const epochOf = (seconds: number): number => Date.UTC(2026, 10, 10, 3, 0, seconds) / 1000;

test("lastApiCallEpoch は本体の会話の応答と away_summary の新しいほうの時刻で、subagent・エラー・合成の行と時刻の無い行を数えない", () => {
  transcript("s1", [
    { type: "assistant", timestamp: at(10, ".123"), message: { model: "claude-opus-5-5" } },
    { type: "system", subtype: "away_summary", timestamp: at(20) },
    { type: "assistant", isSidechain: true, timestamp: at(30), message: { model: "claude-opus-5-5" } },
    { type: "assistant", isApiErrorMessage: true, timestamp: at(40), message: { model: "claude-opus-5-5" } },
    { type: "assistant", timestamp: at(50), message: { model: "<synthetic>" } },
    { type: "assistant", message: { model: "claude-opus-5-5" } },
    { type: "api-request", timestamp: at(60) },
    `{"type":"assistant","timestamp":"${at(70)}","message":{"model":"claude`,
  ]);
  assert.equal(lastApiCallEpoch("s1"), epochOf(20));
  // 小数秒の時刻も秒にそろえて読む
  transcript("s2", [{ type: "assistant", isSidechain: false, isApiErrorMessage: false, timestamp: at(5, ".999"), message: { model: "claude-opus-5-5" } }]);
  assert.equal(lastApiCallEpoch("s2"), epochOf(5));
  // 数える行が無い・記録が無ければ null
  transcript("s3", [{ type: "api-request", timestamp: at(60) }, { type: "assistant", timestamp: at(70), message: { model: "<synthetic>" } }]);
  assert.equal(lastApiCallEpoch("s3"), null);
  assert.equal(lastApiCallEpoch("none"), null);
});

test("lastLineEpoch は時刻を持つ本体の会話の行（応答に限らない）の最新の時刻で、subagent の行と時刻の無い記録を数えない", () => {
  const file = transcript("s1", [
    { type: "user", timestamp: at(10) },
    { type: "assistant", timestamp: at(20, ".5"), message: {} },
    { type: "api-request", timestamp: at(30) },
    { type: "assistant", isSidechain: true, timestamp: at(90), message: {} },
    { type: "mode" },
  ]);
  assert.equal(lastLineEpoch(file), epochOf(30));
  assert.equal(lastLineEpoch(transcript("s2", [{ type: "mode" }, { type: "user", message: { content: "brief" } }])), null);
  assert.equal(lastLineEpoch(join(config, "none.jsonl")), null);
});
