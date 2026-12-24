// prompt cache を延ばすときの共通の決まり（src/lib/keepalive.ts）。見張り・補助を通した使われ方は tests/run.sh の test_keepalive_*・
// test_thread_keepalive_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hoursCheckEpoch,
  hoursCover,
  keepaliveHours,
  keepaliveLog,
  keepaliveStateOf,
  lastRequestCacheOf,
  missedReason,
  weekdayHhmmAt,
  writeKeepaliveState,
  type Hours,
} from "../src/lib/keepalive.ts";

let dir = "";
const savedXdg = process.env.XDG_CONFIG_HOME;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keepalive-"));
  process.env.XDG_CONFIG_HOME = join(dir, "config");
});
afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
});

function hoursAre(text: string): void {
  mkdirSync(join(dir, "config", "local-projects"), { recursive: true });
  writeFileSync(join(dir, "config", "local-projects", "coordinator-keepalive.txt"), `${text}\n`);
}

const WEEKDAYS_9_TO_21: Hours = { fromDay: 1, toDay: 5, from: 900, to: 2100 };

test("hoursCover は曜日の両端を含み、時刻は終わりを含まない", () => {
  for (const weekday of [1, 5]) {
    for (const hhmm of [900, 1200, 2059]) assert.equal(hoursCover(WEEKDAYS_9_TO_21, weekday, hhmm), true, `${weekday} ${hhmm}`);
    for (const hhmm of [0, 859, 2100, 2359]) assert.equal(hoursCover(WEEKDAYS_9_TO_21, weekday, hhmm), false, `${weekday} ${hhmm}`);
  }
  for (const weekday of [6, 7]) assert.equal(hoursCover(WEEKDAYS_9_TO_21, weekday, 1200), false, `${weekday} 1200`);
  // run.sh のテストが書く、いつでも（1-7 00:00-24:00）とどこでもない（1-7 00:00-00:00）時間帯
  assert.equal(hoursCover({ fromDay: 1, toDay: 7, from: 0, to: 2400 }, 7, 2359), true);
  assert.equal(hoursCover({ fromDay: 1, toDay: 7, from: 0, to: 0 }, 1, 0), false);
});

test("weekdayHhmmAt は手元の時刻（TZ）の曜日と時刻で、日曜は 0 ではなく 7", () => {
  const saved = process.env.TZ;
  try {
    // 2025-12-21T15:00:00Z は、日本時間では月曜 0:00、UTC では日曜 15:00
    process.env.TZ = "Asia/Tokyo";
    assert.deepEqual(weekdayHhmmAt(1766329200), { weekday: 1, hhmm: 0 });
    process.env.TZ = "UTC";
    assert.deepEqual(weekdayHhmmAt(1766329200), { weekday: 7, hhmm: 1500 });
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test("keepaliveHours は、設定が無ければ平日 9〜21 時、# から後ろと空の行を読まず、off で止め、書式が違えば invalid", () => {
  assert.deepEqual(keepaliveHours(), { kind: "hours", hours: WEEKDAYS_9_TO_21 });
  hoursAre("# 土曜も延ばす\n\n1-6 08:30-22:00  # 夜は 22 時まで");
  assert.deepEqual(keepaliveHours(), { kind: "hours", hours: { fromDay: 1, toDay: 6, from: 830, to: 2200 } });
  hoursAre("off");
  assert.deepEqual(keepaliveHours(), { kind: "off" });
  for (const bad of [
    "",
    "# 説明だけ",
    "9:00-21:00",
    "1-5 9:00-21:00",
    "mon-fri 09:00-21:00",
    "1-5 09:00-21:00 余り",
    "1-5 09:00-21:00\n6-7 10:00-12:00",
    "off\n1-5 09:00-21:00",
  ]) {
    hoursAre(bad);
    assert.deepEqual(keepaliveHours(), { kind: "invalid" }, JSON.stringify(bad));
  }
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

test("keepalive-state は「<会話の id> <最後の応答の epoch 秒> <状態>」の 1 行で、別の機会のものは空として読む", () => {
  const file = join(dir, "keepalive-state");
  assert.equal(keepaliveStateOf(file, "s1", 100), "");
  writeKeepaliveState(file, "s1", 100, "waiting-draft");
  assert.equal(readFileSync(file, "utf8"), "s1 100 waiting-draft\n");
  assert.equal(keepaliveStateOf(file, "s1", 100), "waiting-draft");
  assert.equal(keepaliveStateOf(file, "s1", 101), "");
  assert.equal(keepaliveStateOf(file, "s2", 100), "");
  writeKeepaliveState(file, "s1", 100, "decided");
  assert.equal(keepaliveStateOf(file, "s1", 100), "decided");
});

test("LATEST_MIN 分を過ぎた機会は、逃した時刻で時間帯を見て、最後に送れなかった理由（無ければ late）で記録する", () => {
  assert.equal(hoursCheckEpoch(54, 1000, 9000), 9000);
  assert.equal(hoursCheckEpoch(55, 1000, 9000), 1000 + 50 * 60);
  assert.equal(missedReason("waiting-draft"), "draft");
  assert.equal(missedReason(""), "late");
});

test("keepaliveLog は project の keepalive.log に、時差つきの手元の時刻から始まるタブ区切りの 8 列を 1 行ずつ足す", () => {
  const project = join(dir, "demo");
  mkdirSync(project);
  keepaliveLog(project, { result: "sent", reason: "-", minutes: 51, tokens: 262000, session: "s1", target: "coordinator" });
  keepaliveLog(project, { result: "skipped", reason: "outside-hours", minutes: 52, tokens: 180000, session: "s2", target: "t001" });
  const lines = readFileSync(join(project, "keepalive.log"), "utf8").split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[2], "");
  const [stamp, ...rest] = lines[0].split("\t");
  // date +%Y-%m-%dT%H:%M:%S%z と同じ形
  assert.match(stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$/);
  assert.deepEqual(rest, ["demo", "sent", "-", "51", "262000", "s1", "coordinator"]);
  assert.deepEqual(lines[1].split("\t").slice(1), ["demo", "skipped", "outside-hours", "52", "180000", "s2", "t001"]);
});
