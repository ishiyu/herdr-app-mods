// claude の会話の記録の読み方（src/lib/agent/claude-code/transcript.ts）。一時フォルダを CLAUDE_CONFIG_DIR にして記録を置く。
// report を通した使われ方は tests/run.sh の test_report_*_context_tokens*・test_report_*_input_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  contextTokensOf,
  humanInputAfter,
  lastApiCallEpoch,
  lastLineEpoch,
  linesContaining,
  transcriptOf,
  turnEnded,
  turnProgressAfter,
} from "../src/lib/agent/claude-code/transcript.ts";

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
  // 記録の大きさより後ろからは何も読めない
  assert.equal(humanInputAfter(file, size + 100), "absent");
  // 人の入力でない行: 知らせ・subagent の結果の受け渡し・見張りの延ばす入力・isMeta・subagent
  appendFileSync(
    file,
    [
      { type: "user", message: { content: "<task-notification>\n</task-notification>" } },
      { type: "user", message: { content: '<agent-message from="a1">\n[Subagent hand-back] 報告\n</agent-message>' } },
      { type: "attachment", attachment: { type: "queued_command", prompt: '<agent-message from="a1">\n[Subagent hand-back] 報告\n</agent-message>' } },
      { type: "user", message: { content: "[local-projects keepalive] 延ばす" } },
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

const turnDuration = { type: "system", subtype: "turn_duration", durationMs: 1000 };

test("turnEnded は本体の会話の最後の行が turn_duration なら true、user・assistant の行なら false", () => {
  transcript("s1", [{ type: "user", message: { content: "依頼" } }, assistant(1, 2, 3), turnDuration]);
  assert.equal(turnEnded("s1"), true);
  // ターンの後に次の入力（バックグラウンドの作業の終わりの知らせなど）が来た
  transcript("s2", [assistant(1, 2, 3), turnDuration, { type: "user", message: { content: "<task-notification>" } }]);
  assert.equal(turnEnded("s2"), false);
  transcript("s3", [turnDuration, assistant(1, 2, 3)]);
  assert.equal(turnEnded("s3"), false);
});

test("turnEnded は subagent の行と書きかけの行を飛ばし、見る行が無い・記録が無ければ null", () => {
  transcript("s1", [
    turnDuration,
    assistant(1, 2, 3, { isSidechain: true }),
    { type: "user", isSidechain: true, message: { content: "subagent への指示" } },
    '{"type":"user","message":{"content":"書きか',
  ]);
  assert.equal(turnEnded("s1"), true);
  transcript("s2", [assistant(1, 2, 3, { isSidechain: true })]);
  assert.equal(turnEnded("s2"), null);
  transcript("s3", [{ type: "mode" }]);
  assert.equal(turnEnded("s3"), null);
  assert.equal(turnEnded("none"), null);
});

test("turnEnded が見るのは user・assistant・turn_duration の行の最後の 50 行だけ", () => {
  const sidechain = (n: number) => Array.from({ length: n }, () => assistant(1, 2, 3, { isSidechain: true }));
  // 間に挟まるほかの種類の行は 50 行に数えない
  transcript("s1", [turnDuration, ...sidechain(49), { type: "attachment" }]);
  assert.equal(turnEnded("s1"), true);
  transcript("s2", [turnDuration, ...sidechain(50)]);
  assert.equal(turnEnded("s2"), null);
});

const answered = (at: string, extra = {}) => ({ ...assistant(1, 2, 3), timestamp: at, ...extra });
const awaySummary = (at: string) => ({ type: "system", subtype: "away_summary", timestamp: at });
const epochOf = (at: string) => Date.parse(at) / 1000;

test("lastApiCallEpoch は応答の行と away_summary の行のうち最も新しい時刻（epoch 秒。小数秒は切り捨て）", () => {
  transcript("s1", [answered("2026-12-24T05:00:00.900Z"), awaySummary("2026-12-24T05:03:10.999Z")]);
  assert.equal(lastApiCallEpoch("s1"), epochOf("2026-12-24T05:03:10Z"));
  // 最後の行でなく最も新しい時刻
  transcript("s2", [answered("2026-12-24T05:10:00.000Z"), answered("2026-12-24T05:01:00.000Z")]);
  assert.equal(lastApiCallEpoch("s2"), epochOf("2026-12-24T05:10:00Z"));
  // 小数秒の無い時刻も読む
  transcript("s3", [answered("2026-12-24T05:10:00Z")]);
  assert.equal(lastApiCallEpoch("s3"), epochOf("2026-12-24T05:10:00Z"));
});

test("lastApiCallEpoch はエラーの行・<synthetic> の行・subagent の行・away_summary でない system の行を数えない", () => {
  transcript("s1", [
    answered("2026-12-24T05:00:00.000Z"),
    answered("2026-12-24T06:00:00.000Z", { isApiErrorMessage: true }),
    answered("2026-12-24T06:01:00.000Z", { message: { model: "<synthetic>" } }),
    answered("2026-12-24T06:02:00.000Z", { isSidechain: true }),
    { type: "system", subtype: "turn_duration", timestamp: "2026-12-24T06:03:00.000Z", note: '"type":"assistant"' },
  ]);
  assert.equal(lastApiCallEpoch("s1"), epochOf("2026-12-24T05:00:00Z"));
  // isApiErrorMessage が false の行は応答として数える
  transcript("s2", [answered("2026-12-24T05:00:00.000Z", { isApiErrorMessage: false })]);
  assert.equal(lastApiCallEpoch("s2"), epochOf("2026-12-24T05:00:00Z"));
});

test("lastApiCallEpoch は読めない時刻の行を飛ばし、数える行が無い・記録が無ければ null", () => {
  transcript("s1", [
    answered("2026-12-24T05:00:00.000Z"),
    answered("2026-12-24 06:00:00"),
    answered("2026-12-24T06:00:00.000+09:00"),
    { ...assistant(1, 2, 3), timestamp: 1766552400 },
  ]);
  assert.equal(lastApiCallEpoch("s1"), epochOf("2026-12-24T05:00:00Z"));
  transcript("s2", [answered("昨日"), { type: "user", timestamp: "2026-12-24T05:00:00.000Z" }]);
  assert.equal(lastApiCallEpoch("s2"), null);
  assert.equal(lastApiCallEpoch("none"), null);
});

// 2026-11-10T03:00:00Z からの秒数の時刻の行
const atSec = (seconds: number, fraction = ""): string => new Date(Date.UTC(2026, 10, 10, 3, 0, seconds)).toISOString().replace(/\.000Z$/, `${fraction}Z`);
const epochAtSec = (seconds: number): number => Date.UTC(2026, 10, 10, 3, 0, seconds) / 1000;

test("lastLineEpoch は時刻を持つ本体の会話の行（応答に限らない）の最新の時刻で、subagent の行と時刻の無い記録を数えない", () => {
  const file = transcript("s1", [
    { type: "user", timestamp: atSec(10) },
    { type: "assistant", timestamp: atSec(20, ".5"), message: {} },
    { type: "api-request", timestamp: atSec(30) },
    { type: "assistant", isSidechain: true, timestamp: atSec(90), message: {} },
    { type: "mode" },
  ]);
  assert.equal(lastLineEpoch(file), epochAtSec(30));
  assert.equal(lastLineEpoch(transcript("s2", [{ type: "mode" }, { type: "user", message: { content: "brief" } }])), null);
  assert.equal(lastLineEpoch(join(config, "none.jsonl")), null);
});

test("turnProgressAfter は、バイトで数えた位置より後ろの行だけで、メッセージと API への送信を見る", () => {
  const SESSION = "aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb";
  const file = join(config, "projects", "stub", `${SESSION}.jsonl`);
  assert.equal(turnProgressAfter(SESSION, 0), "none");
  mkdirSync(dirname(file), { recursive: true });
  // 前の会話の行（多バイトの字を含む）。--resume ではここより後ろだけを見る
  const before = '{"type":"user","message":{"content":"前の入力"}}\n{"type":"assistant"}\n';
  writeFileSync(file, before);
  const offset = Buffer.byteLength(before);
  assert.equal(turnProgressAfter(SESSION, 0), "started");
  assert.equal(turnProgressAfter(SESSION, offset), "none");
  // 書きかけの行・api-request-blob は数えない
  writeFileSync(file, `${before}{"type":"user","message":{"content":"新しい"}}\n{"type":"api-request-blob"}\n{"type":"api-requ`);
  assert.equal(turnProgressAfter(SESSION, offset), "received");
  writeFileSync(file, `${before}{"type":"user"}\n{"type":"api-request-shape"}\n`);
  assert.equal(turnProgressAfter(SESSION, offset), "started");
});
