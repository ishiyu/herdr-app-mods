// クラウドのセッションの知らせの常駐の、読む先が GitHub のときの判定（cloud-watch/github.ts の judge・selectActive）と、
// 設定の読み方（lib/cloud-watch-config.ts の readWatchConfig・readCloudWatchSource）。gh を使う見回りの通しは
// tests/run.sh の test_cloud_watch_github_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judge, selectActive } from "../src/cloud-watch/github.ts";
import { DEFAULTS, readCloudWatchSource, readWatchConfig } from "../src/lib/cloud-watch-config.ts";

const MIN = 60 * 1000;
const NOW = Date.parse("2026-12-02T12:00:00Z");
const cfg = { ...DEFAULTS };
const iso = (minAgo) => new Date(NOW - minAgo * MIN).toISOString();
const rec = (issue, minAgo, session = `session_${issue}_${minAgo}`) => ({ session, kind: "impl", repo: "o/r", issue, fired_at: iso(minAgo) });
const fired = { status: "fired", failedBefore: null };
const none = { running: false, failed: false, pr: null };

test("judge: running が付いたら着手。次の見回りで同じなら知らせない", () => {
  const r = judge(rec(11, 5), fired, { ...none, running: true }, NOW, cfg);
  assert.equal(r.state.status, "started");
  assert.deepEqual(r.notes, ["実装 #11（o/r）のセッションが着手した（auto-impl:running が付いた）"]);
  assert.deepEqual(judge(rec(11, 6), r.state, { ...none, running: true }, NOW, cfg).notes, []);
});

test("judge: running が外れて呼んだ後の PR があれば PR で終わった。running を見る前に終わっていても同じ", () => {
  const started = { status: "started", failedBefore: null, goneCount: 0 };
  const r = judge(rec(11, 60), started, { ...none, pr: 80 }, NOW, cfg);
  assert.equal(r.state.status, "done");
  assert.equal(r.state.pr, 80);
  assert.deepEqual(r.notes, ["実装 #11（o/r）の draft PR #80 ができて終わった"]);
  assert.equal(judge(rec(11, 60), fired, { ...none, pr: 80 }, NOW, cfg).state.status, "done");
});

test("judge: running が付いたままなら PR があっても終わりにしない（autoimpl は PR を作ってから running を外す）", () => {
  const started = { status: "started", failedBefore: null, goneCount: 0 };
  const r = judge(rec(11, 60), started, { running: true, failed: false, pr: 80 }, NOW, cfg);
  assert.equal(r.state.status, "started");
  assert.deepEqual(r.notes, []);
});

test("judge: 呼んだ後に failed が付いたら止まった（着手を見ていなくても）", () => {
  const r = judge(rec(12, 30), { ...fired, failedBefore: false }, { ...none, failed: true }, NOW, cfg);
  assert.equal(r.state.status, "stopped");
  assert.deepEqual(r.notes, ["実装 #12（o/r）は止まった（auto-impl:failed が付いた。理由は issue のコメントにある）"]);
});

test("judge: 呼ぶ前から付いていた failed は 1 回だけ知らせ、止まったとはみなさない", () => {
  const before = { ...fired, failedBefore: true };
  const r1 = judge(rec(15, 2), before, { ...none, failed: true }, NOW, cfg);
  assert.equal(r1.state.status, "fired");
  assert.equal(r1.notes.length, 1);
  assert.match(r1.notes[0], /呼ぶ前から auto-impl:failed が付いている/);
  const r2 = judge(rec(15, 3), r1.state, { running: true, failed: true, pr: null }, NOW, cfg);
  assert.equal(r2.state.status, "started");
  assert.deepEqual(r2.notes, ["実装 #15（o/r）のセッションが着手した（auto-impl:running が付いた）"]);
  assert.equal(judge(rec(15, 60), r2.state, { running: false, failed: true, pr: 81 }, NOW, cfg).state.status, "done");
});

test("judge: 着手の後に running が外れ、PR も新しい failed も無いまま 2 回続いたら、終わり方が分からないと知らせる", () => {
  const started = { status: "started", failedBefore: null, goneCount: 0 };
  const r1 = judge(rec(14, 60), started, none, NOW, cfg);
  assert.equal(r1.state.status, "started");
  assert.deepEqual(r1.notes, []);
  const r2 = judge(rec(14, 61), r1.state, none, NOW, cfg);
  assert.equal(r2.state.status, "ended");
  assert.equal(r2.notes.length, 1);
  assert.match(r2.notes[0], /running が外れたが、呼んだ後の draft PR も auto-impl:failed も見えない（https:\/\/claude\.ai\/code\/session_14_61 か/);
  // 合間に running が戻れば数え直す
  const back = judge(rec(14, 61), r1.state, { ...none, running: true }, NOW, cfg);
  assert.equal(back.state.goneCount, 0);
});

test("judge: 呼んでから NO_START_MIN 分 running が付かなければ 1 回だけ知らせ、見続ける", () => {
  assert.deepEqual(judge(rec(13, 14), fired, none, NOW, cfg).notes, []);
  const r = judge(rec(13, 15, "session_X"), fired, none, NOW, cfg);
  assert.equal(r.state.status, "fired");
  assert.deepEqual(r.notes, [
    "実装 #13（o/r）は呼んでから 15 分たっても auto-impl:running が付かない（着手しないと判定したのか、まだ始まっていないのかは GitHub からは区別できない。https://claude.ai/code/session_X を見る）",
  ]);
  assert.deepEqual(judge(rec(13, 30), r.state, none, NOW, cfg).notes, []);
  // 遅れて着手すれば知らせる
  assert.equal(judge(rec(13, 30), r.state, { ...none, running: true }, NOW, cfg).state.status, "started");
});

test("judge: 呼んでから NO_END_MIN 分たっても running のままなら 1 回だけ知らせる", () => {
  const started = { status: "started", failedBefore: null, goneCount: 0 };
  assert.deepEqual(judge(rec(14, 179), started, { ...none, running: true }, NOW, cfg).notes, []);
  const r = judge(rec(14, 180, "session_Y"), started, { ...none, running: true }, NOW, cfg);
  assert.deepEqual(r.notes, ["実装 #14（o/r）は呼んでから 180 分たっても auto-impl:running が付いたまま（https://claude.ai/code/session_Y か、issue のラベルを gh で確かめる）"]);
  assert.deepEqual(judge(rec(14, 200), r.state, { ...none, running: true }, NOW, cfg).notes, []);
});

test("judge: 呼んでから GIVE_UP_MIN 分たっても終わらなければ見るのをやめる", () => {
  const r = judge(rec(14, 1440), { status: "started", failedBefore: null, goneCount: 0, noEndNoted: true }, { ...none, running: true }, NOW, cfg);
  assert.equal(r.state.status, "gaveup");
  assert.match(r.notes.at(-1), /1440 分たっても終わりが見えない（auto-impl:running が付いたまま）ので、見るのをやめる/);
  const r2 = judge(rec(13, 1440), { ...fired, noStartNoted: true }, none, NOW, cfg);
  assert.equal(r2.state.status, "gaveup");
  assert.match(r2.notes.at(-1), /（着手が見えない）/);
});

test("selectActive: 終わった呼び出し・古い記録・実装でない行は見ず、同じ issue は最後に呼んだものだけを見る", () => {
  const records = [
    rec(11, 30, "s_old_call"),
    rec(11, 2, "s_new_call"),
    rec(12, 10, "s_done"),
    rec(13, 1441, "s_too_old"),
    { session: "s_qa", kind: "qa", repo: "o/r", issue: 14, fired_at: iso(1) },
    { session: "s_bad", kind: "impl", repo: "o/r; rm", issue: 15, fired_at: iso(1) },
  ];
  const { sessions, active } = selectActive(records, { s_old_call: { status: "started" }, s_done: { status: "done" }, s_gone: { status: "started" } }, NOW, cfg);
  assert.deepEqual(active.map((r) => r.session), ["s_new_call"]);
  assert.equal(sessions.s_old_call.status, "superseded");
  assert.deepEqual(sessions.s_new_call, { status: "fired", failedBefore: null });
  assert.equal(sessions.s_done.status, "done");
  assert.equal(sessions.s_too_old.status, "old");
  assert.equal(sessions.s_qa.status, "ignored");
  assert.equal(sessions.s_bad.status, "ignored");
  assert.equal(sessions.s_gone, undefined, "記録から消えた呼び出しの状態は捨てる");
});

test("readWatchConfig: 設定が無ければ既定（github）。値が決めた形でなければ投げる", () => {
  const home = mkdtempSync(join(tmpdir(), "cloud-watch-"));
  const saved = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  try {
    assert.deepEqual(readWatchConfig(), DEFAULTS);
    mkdirSync(join(home, "local-projects"));
    const conf = join(home, "local-projects", "cloud-watch.conf");
    writeFileSync(conf, "# コメント\n  SOURCE=workers \nNO_START_MIN=20\nPOLL_SEC=60\nSOURCE =github\n");
    assert.deepEqual(readWatchConfig(), { ...DEFAULTS, SOURCE: "workers", NO_START_MIN: 20, POLL_SEC: 60 });
    writeFileSync(conf, "SOURCE=ntfy\n");
    assert.throws(() => readWatchConfig(), /SOURCE= は github か workers: 'ntfy'/);
    writeFileSync(conf, "NO_END_MIN=0\n");
    assert.throws(() => readWatchConfig(), /NO_END_MIN= は 1 以上の整数: '0'/);
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
  }
});

// _lib.sh の cloud_watch_source と同じ読み方。pr-watch が Workers に書くかをこれで決める
test("readCloudWatchSource: SOURCE= だけを見て、無い・空なら github。前後の空白と # の行を除き、後ろの行が勝つ。決めた値でなければ投げる", () => {
  const home = mkdtempSync(join(tmpdir(), "cloud-watch-source-"));
  const saved = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  try {
    assert.equal(readCloudWatchSource(), "github", "設定のファイルが無い");
    mkdirSync(join(home, "local-projects"));
    const conf = join(home, "local-projects", "cloud-watch.conf");
    writeFileSync(conf, "POLL_SEC=60\n");
    assert.equal(readCloudWatchSource(), "github", "SOURCE= の行が無い");
    writeFileSync(conf, "SOURCE=\n");
    assert.equal(readCloudWatchSource(), "github", "SOURCE= が空");
    writeFileSync(conf, "\t SOURCE= workers \t\n");
    assert.equal(readCloudWatchSource(), "workers", "前後の空白");
    writeFileSync(conf, "SOURCE=workers\n# SOURCE=github\n");
    assert.equal(readCloudWatchSource(), "workers", "# の行は読まない");
    writeFileSync(conf, "SOURCE=github\nSOURCE=workers");
    assert.equal(readCloudWatchSource(), "workers", "後ろの行が勝つ（最後の行に改行が無くても）");
    writeFileSync(conf, "SOURCE=workers\nSOURCE=\n");
    assert.equal(readCloudWatchSource(), "github", "後ろの空の行が勝つ");
    // 判定の時間の誤りでは投げない（readWatchConfig は投げる）
    writeFileSync(conf, "SOURCE=workers\nNO_START_MIN=abc\n");
    assert.equal(readCloudWatchSource(), "workers", "SOURCE= のほかの誤り");
    writeFileSync(conf, "SOURCE=ntfy\n");
    assert.throws(() => readCloudWatchSource(), { message: `${conf} の SOURCE= は github か workers: 'ntfy'` });
    writeFileSync(conf, "SOURCE=Workers\n");
    assert.throws(() => readCloudWatchSource(), /SOURCE= は github か workers: 'Workers'/);
  } finally {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
  }
});
