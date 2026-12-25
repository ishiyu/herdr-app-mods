// thread の状況のまとめ（src/bin/status.ts）。使い捨ての project に偽の thread のフォルダを置いて子として起こす。
// thread.json に terminal を書かないので host に問い合わせない。terminal の状態で決まる見出し（許可待ち・エラー・作業中・待機中）は、
// 出力を組み立てる statusText に rowsOf の行を直接渡して確かめる（host を偽物にしない）
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rowsOf, threadOf } from "../src/state.js";
import { mainLagOf, type StatusInput, statusText, type ThreadPrs } from "../src/bin/status.ts";
import { localDateHourMinute, localHourMinute, utcStamp } from "../src/lib/clock.ts";
import type { Row } from "../src/bin/thread-listing.ts";

const SCRIPT = fileURLToPath(new URL("../src/bin/status.ts", import.meta.url));
const MINUTE = 60 * 1000;
// bun test は自分の時間帯を UTC にするが、子は TZ を渡さないと手元の時間帯になる。期待の手元の時刻とそろえる
const CHILD_ENV = { ...process.env, TZ: Intl.DateTimeFormat().resolvedOptions().timeZone };

type FakeThread = { id: string; title: string; status?: Record<string, unknown>; question?: string; prs?: unknown[] };

function project(threads: FakeThread[]): string {
  const dir = mkdtempSync(join(tmpdir(), "status-"));
  writeFileSync(join(dir, "project.json"), JSON.stringify({ name: "demo" }));
  mkdirSync(join(dir, "threads"));
  for (const t of threads) {
    const td = join(dir, "threads", t.id);
    mkdirSync(td);
    writeFileSync(join(td, "thread.json"), JSON.stringify({ id: t.id, title: t.title }));
    if (t.status) writeFileSync(join(td, "status.json"), JSON.stringify(t.status));
    if (t.question) writeFileSync(join(td, "question.md"), t.question);
    if (t.prs) writeFileSync(join(td, "prs.json"), JSON.stringify({ prs: t.prs }));
  }
  return dir;
}

function shown(dir: string, ...args: string[]): string {
  const r = spawnSync(process.execPath, [SCRIPT, dir, ...args], { encoding: "utf8", env: CHILD_ENV });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return r.stdout;
}

// 「## <名前>（<件数>）」から次の空行までの行
function section(out: string, name: string): string[] {
  const lines = out.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## ${name}（`));
  assert.notEqual(start, -1, `節「${name}」が無い:\n${out}`);
  const end = lines.indexOf("", start);
  return lines.slice(start, end === -1 ? undefined : end);
}

const ago = (minutes: number) => utcStamp(new Date(Date.now() - minutes * MINUTE));
// 仕様の時刻の書き方: 今日なら HH:MM、今日でなければ YYYY-MM-DD HH:MM（手元の時刻）
const label = (date: Date, now: Date = new Date()) =>
  localDateHourMinute(date).slice(0, 10) === localDateHourMinute(now).slice(0, 10) ? localHourMinute(date) : localDateHourMinute(date);

test("done 1 本・waiting 1 本・未回答の質問 1 件: 終わったもの・あなた待ちに出て、見せた時刻を書くので 2 回目は終わったものがなしになる", () => {
  const dir = project([
    { id: "t001", title: "README の修正", status: { status: "done", summary: "直した", at: ago(10), detail: "/d/t001.md", contextTokens: 1234 }, prs: [{ number: 7, state: "MERGED" }] },
    { id: "t002", title: "CI 待ち", status: { status: "waiting", summary: "CI を待つ", at: ago(30), expectedAt: ago(5) } },
    { id: "t003", title: "案の選択", status: { status: "needs-you", summary: "案を選んでほしい", at: ago(20) }, question: "<!-- 書いた -->\n# どちらの案にする？\n\n本文\n" },
  ]);
  const first = shown(dir);
  assert.match(first.split("\n")[0], /^thread の状況（\d{2}:\d{2} 時点。前回見せた記録はありません）$/);
  assert.deepEqual(section(first, "前回から終わったもの"), [
    "## 前回から終わったもの（1）",
    "- t001 停止 README の修正",
    "  要約: 直した",
    "  詳細: /d/t001.md",
    "  PR: #7",
  ]);
  assert.deepEqual(section(first, "あなた待ち"), ["## あなた待ち（1）", "- t003 あなた待ち 案の選択", "  質問: どちらの案にする？"]);
  assert.deepEqual(section(first, "取り込み待ちの PR"), ["## 取り込み待ちの PR（0）", "なし"]);
  // 書く値は 1 行目の「いま」と同じ（秒まで）
  const stamp = readFileSync(join(dir, "status-shown-at"), "utf8");
  assert.match(stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n$/);
  assert.equal(first.split("\n")[0], `thread の状況（${label(new Date(stamp.trim()))} 時点。前回見せた記録はありません）`);

  const second = shown(dir);
  assert.equal(second.split("\n")[0].endsWith(`前回見せたのは ${label(new Date(stamp.trim()))}）`), true, second);
  assert.deepEqual(section(second, "前回から終わったもの"), ["## 前回から終わったもの（0）", "なし"]);
  // あなた待ちは「前回から」ではなく、いまの状態なので 2 回目も出る
  assert.deepEqual(section(second, "あなた待ち").length, 3);
});

test("status-shown-at より前の done は出ず、同じ秒と後の done が出る", () => {
  const shownAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60 * MINUTE);
  const dir = project([
    { id: "t001", title: "前", status: { status: "done", summary: "a", at: utcStamp(new Date(shownAt.getTime() - MINUTE)) } },
    { id: "t002", title: "同じ秒", status: { status: "done", summary: "b", at: utcStamp(shownAt) } },
    { id: "t003", title: "後", status: { status: "done", summary: "c", at: utcStamp(new Date(shownAt.getTime() + 1000)) } },
  ]);
  writeFileSync(join(dir, "status-shown-at"), `${utcStamp(shownAt)}\n`);
  assert.deepEqual(section(shown(dir), "前回から終わったもの"), ["## 前回から終わったもの（2）", "- t003 停止 後", "  要約: c", "- t002 停止 同じ秒", "  要約: b"]);
});

// #137: status-shown-at も at も秒までなので、読み取りの後に同じ秒のうちに書かれた 1 件は at が status-shown-at と同じ値になる。
// 1 回目が書いた値をそのまま at にして足すことで、その 1 件を時刻を差し込まずに作る
test("1 回目の読み取りの後に同じ秒のうちに書かれた done と知らせは、2 回目の前回からに出る", () => {
  const dir = project([{ id: "t001", title: "作業" }]);
  const first = shown(dir);
  assert.deepEqual(section(first, "前回から終わったもの"), ["## 前回から終わったもの（0）", "なし"]);
  assert.deepEqual(section(first, "前回からの見張りの知らせ"), ["## 前回からの見張りの知らせ（0）", "なし"]);
  const stamp = readFileSync(join(dir, "status-shown-at"), "utf8").trim();
  writeFileSync(join(dir, "threads/t001/status.json"), JSON.stringify({ status: "done", summary: "直した", at: stamp }));
  writeFileSync(join(dir, "notices.jsonl"), `${JSON.stringify({ at: stamp, kind: "pr", text: "PR #9 の CI が通りました" })}\n`);

  const second = shown(dir);
  assert.deepEqual(section(second, "前回から終わったもの"), ["## 前回から終わったもの（1）", "- t001 停止 作業", "  要約: 直した"]);
  assert.deepEqual(section(second, "前回からの見張りの知らせ"), [
    "## 前回からの見張りの知らせ（1）",
    `- ${label(new Date(stamp))} pr PR #9 の CI が通りました`,
  ]);
});

test("--peek は見せた時刻を書かないので、2 回目も終わったものが出る", () => {
  const dir = project([{ id: "t001", title: "README の修正", status: { status: "done", summary: "直した", at: ago(1) } }]);
  shown(dir, "--peek");
  assert.equal(existsSync(join(dir, "status-shown-at")), false);
  assert.deepEqual(section(shown(dir, "--peek"), "前回から終わったもの").slice(0, 2), ["## 前回から終わったもの（1）", "- t001 停止 README の修正"]);
});

test("done の thread の prs.json に OPEN の PR があれば取り込み待ちに出る。MERGED だけの thread と done でない thread の PR は出ない", () => {
  const dir = project([
    {
      id: "t001",
      title: "取り込み待ち",
      status: { status: "done", summary: "a", at: ago(1) },
      prs: [
        { repo: "/無い/repo", number: 50, branch: "tmp/a", state: "OPEN", checks: "SUCCESS" },
        { repo: "/無い/repo", number: 51, branch: "tmp/b", state: "OPEN", checks: null },
        { number: 49, state: "MERGED" },
      ],
    },
    { id: "t002", title: "マージ済み", status: { status: "done", summary: "b", at: ago(1) }, prs: [{ number: 60, state: "MERGED" }] },
    { id: "t003", title: "まだ作業中", status: { status: "waiting", summary: "c", at: ago(1) }, prs: [{ number: 70, state: "OPEN", checks: "PENDING" }] },
  ]);
  const recorded = new Date(Date.now() - 3 * MINUTE);
  utimesSync(join(dir, "threads/t001/prs.json"), recorded, recorded);
  const out = shown(dir);
  const merging = section(out, "取り込み待ちの PR");
  assert.equal(merging[0], "## 取り込み待ちの PR（2）");
  assert.deepEqual(merging.slice(1, 3), ["- t001 停止 取り込み待ち", `  PR: #50 CI SUCCESS（${label(recorded)} に記録）。main との差は不明（fatal: cannot change to '/無い/repo': No such file or directory）`]);
  assert.ok(merging[4].startsWith(`  PR: #51 CI 不明（${label(recorded)} に記録）。main との差は不明`), merging[4]);
  assert.equal(out.includes("#60 CI"), false);
  assert.equal(out.includes("#70"), false);
  // 終わったものには状態を問わず全部の PR の番号
  assert.equal(section(out, "前回から終わったもの").includes("  PR: #50・#51・#49"), true);
});

test("見張りの知らせは status-shown-at と同じ秒か後のものだけを古い順に出す", () => {
  const shownAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 60 * MINUTE);
  const at = (minutes: number) => utcStamp(new Date(shownAt.getTime() + minutes * MINUTE));
  const dir = project([]);
  writeFileSync(join(dir, "status-shown-at"), `${utcStamp(shownAt)}\n`);
  writeFileSync(
    join(dir, "notices.jsonl"),
    [
      { at: at(-1), kind: "pr", text: "前の知らせ" },
      { at: at(0), kind: "pr", text: "同じ秒の知らせ" },
      { at: at(20), kind: "cloud", text: "後の知らせ 2" },
      { at: at(10), kind: "pr", text: "後の知らせ 1" },
    ].map((x) => `${JSON.stringify(x)}\n`).join(""),
  );
  const fmt = (minutes: number) => label(new Date(shownAt.getTime() + minutes * MINUTE));
  assert.deepEqual(section(shown(dir), "前回からの見張りの知らせ"), [
    "## 前回からの見張りの知らせ（3）",
    `- ${fmt(0)} pr 同じ秒の知らせ`,
    `- ${fmt(10)} pr 後の知らせ 1`,
    `- ${fmt(20)} cloud 後の知らせ 2`,
  ]);
});

test("notices.jsonl に読めない行があれば、何も出さず見せた時刻も書かずに 1 で終わる", () => {
  const dir = project([]);
  writeFileSync(join(dir, "notices.jsonl"), `${JSON.stringify({ at: ago(1), kind: "pr", text: "a" })}\n{書きかけ\n`);
  const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8", env: CHILD_ENV });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "status: notices.jsonl の 2 行目を読めません\n");
  assert.equal(existsSync(join(dir, "status-shown-at")), false);
});

test("見せた時刻を書けなければ、出力の後に理由を 1 行出して 1 で終わる", () => {
  const dir = project([]);
  mkdirSync(join(dir, "status-shown-at"));
  const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8", env: CHILD_ENV });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^thread の状況（/);
  assert.match(r.stderr, /^status: status-shown-at を書けません（[^\n]*\n$/);
});

test("引数の数が違う・project.json が無いときは usage で 1。読めない thread のファイルは pj ls と同じ文で 1", () => {
  const dir = project([]);
  for (const args of [[], [dir, "--json"], [dir, "--peek", "x"], [join(dir, "threads")]]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: CHILD_ENV });
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /^usage: .*status\.ts <project のフォルダ> \[--peek\]\n$/);
  }
  const broken = project([{ id: "t001", title: "a" }]);
  writeFileSync(join(broken, "threads/t001/status.json"), "{書きかけ");
  const r = spawnSync(process.execPath, [SCRIPT, broken], { encoding: "utf8", env: CHILD_ENV });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^読めないファイルがあります: threads\/t001\/status\.json を JSON として読めません: /);
});

// --- 出力を組み立てる関数に、rowsOf の行を直接渡す

// thread.json の中身を渡すので threadOf は null を返さない
function thread(id: string, terminal: string, status: Record<string, unknown> | null, current: string | null = null) {
  return threadOf({ thread: JSON.stringify({ id, title: `題 ${id}`, terminal }), status: status === null ? null : JSON.stringify(status), question: null, current })!;
}

function input(rows: Row[], now: Date, extra: Partial<StatusInput> = {}): StatusInput {
  return { now, shownAt: null, rows, prs: new Map<string, ThreadPrs>(), notices: [], ...extra };
}

test("terminal の状態で決まる許可待ち・エラーはあなた待ちに、作業中・待機中は動いている thread に出る（見出しは rowsOf のまま）", () => {
  const now = new Date();
  const past = utcStamp(new Date(now.getTime() - 10 * MINUTE));
  const future = new Date(now.getTime() + 30 * MINUTE);
  const threads = [
    thread("t001", "w1", { status: "waiting", summary: "許可を待つ", at: past }),
    thread("t002", "w2", null),
    thread("t003", "w3", { status: "done", summary: "前の報告", at: past, contextTokens: 123456 }),
    thread("t004", "w4", { status: "waiting", summary: "CI を待つ", at: past, expectedAt: past, contextTokens: 2345 }, `waiting ${past}`),
    thread("t005", "w5", { status: "waiting", summary: "レビューを待つ", at: past, expectedAt: utcStamp(future) }, `waiting ${past}`),
  ];
  const terminals = [
    { address: "w1", state: "live", status: "blocked", cwd: null },
    { address: "w2", state: "live", status: "error", cwd: null },
    { address: "w3", state: "live", status: "working", cwd: null },
    { address: "w4", state: "live", status: "idle", cwd: null },
    { address: "w5", state: "live", status: "idle", cwd: null },
  ];
  const out = statusText(input(rowsOf(threads, terminals), now));
  assert.deepEqual(section(out, "あなた待ち"), ["## あなた待ち（2）", "- t001 許可待ち 題 t001", "  要約: 許可を待つ", "- t002 エラー 題 t002"]);
  assert.deepEqual(section(out, "動いている thread"), [
    "## 動いている thread（3）",
    "- t003 作業中 題 t003",
    "  要約: 前の報告",
    "  context: 123k",
    "- t005 待機中 題 t005",
    "  要約: レビューを待つ",
    `  見込み: ${label(future, now)}`,
    "- t004 待機中 題 t004",
    "  要約: CI を待つ",
    `  見込み: ${label(new Date(past), now)}（過ぎている）`,
    "  context: 2.3k",
  ]);
});

test("今日でない時刻は日付も付ける", () => {
  const now = new Date(2026, 11, 24, 9, 30);
  const yesterday = new Date(2026, 11, 23, 23, 5);
  const t = thread("t001", "w1", { status: "waiting", summary: "待つ", at: utcStamp(yesterday), expectedAt: utcStamp(yesterday) }, `waiting ${utcStamp(yesterday)}`);
  const out = statusText(input(rowsOf([t], [{ address: "w1", state: "live", status: "idle", cwd: null }]), now, { shownAt: yesterday }));
  assert.equal(out.split("\n")[0], "thread の状況（09:30 時点。前回見せたのは 2026-12-23 23:05）");
  assert.equal(section(out, "動いている thread").includes("  見込み: 2026-12-23 23:05（過ぎている）"), true);
});

// --- main との差（手元の origin の記録で数える）

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
}

test("main との差は、origin の既定のブランチ（決め打ちしない）より何コミット遅れているかを数え、ref が無ければ不明と理由を出す", () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), "status-git-")));
  const origin = join(t, "origin");
  execFileSync("git", ["init", "-q", "--template=", "-b", "trunk", origin]);
  git(origin, "commit", "-q", "--allow-empty", "-m", "1");
  git(origin, "branch", "tmp/old");
  git(origin, "commit", "-q", "--allow-empty", "-m", "2");
  git(origin, "commit", "-q", "--allow-empty", "-m", "3");
  git(origin, "branch", "tmp/new");
  const work = join(t, "work");
  execFileSync("git", ["clone", "-q", origin, work]);
  assert.equal(mainLagOf(work, "tmp/new"), "trunk に追いついている");
  assert.equal(mainLagOf(work, "tmp/old"), "trunk より 2 コミット遅れ（手元の origin の記録）");
  assert.match(mainLagOf(work, "tmp/none"), /^trunk との差は不明（fatal: .+）$/);
  // fetch しないので、origin が進んでも手元の記録のまま数える
  git(origin, "commit", "-q", "--allow-empty", "-m", "4");
  assert.equal(mainLagOf(work, "tmp/new"), "trunk に追いついている");
  // origin/HEAD が無い（clone でなく remote を足しただけ）と既定のブランチを決められない
  git(work, "remote", "set-head", "origin", "--delete");
  assert.match(mainLagOf(work, "tmp/new"), /^main との差は不明（fatal: .+）$/);
  assert.equal(mainLagOf(work, undefined), "main との差は不明（prs.json に repo か branch がありません）");
});
