import { test } from "node:test";
import assert from "node:assert/strict";
import { childCwdsOf, projectFoldersOf, coordinatorProjectOf, listingOf, countsLabel, countsTip, signatureOf, unlistedTerminalsOf } from "../coordinator.js";

// project のフォルダと、pj ls が監視させるフォルダ。my-agents は置き場所を知らないので、どちらも project-threads の実際の名前にしない
const P = "/r/projects/pj";
const W = `${P}/w`;

test("childCwdsOf: 動いている子の作業フォルダを、並べて重複を除いて出す", () => {
  const all = [
    { address: "t5b", parent: null, state: "live", cwd: "/somewhere/else" },
    { address: "t20p", parent: "t5b", state: "live", cwd: `${W}/a2/` },
    { address: "t186", parent: "t5b", state: "live", cwd: P },
    { address: "t21p", parent: "t5b", state: "live", cwd: `${W}/a2` },
  ];
  assert.deepEqual(childCwdsOf("t5b", all), [P, `${W}/a2`]);
});

test("childCwdsOf: 自分の terminal の cwd・終わった子・ほかの親の子は入れない", () => {
  const all = [
    { address: "ta", parent: null, state: "live", cwd: P },
    { address: "t2", parent: "ta", state: "exited", cwd: `${W}/a1` },
    { address: "t3", parent: "tb", state: "live", cwd: `${W}/a2` },
  ];
  assert.deepEqual(childCwdsOf("ta", all), []);
});

test("childCwdsOf: ほかのマシンの agent は数えない（project.json と pj を読めない）", () => {
  const all = [{ address: "vps/t1", parent: "vps/t7", state: "live", cwd: `${W}/a1` }];
  assert.equal(childCwdsOf("vps/t7", all), null);
});

test("projectFoldersOf: 作業フォルダ・1 つ上・2 つ上を、重複を除いて出す", () => {
  assert.deepEqual(projectFoldersOf([P, `${W}/a2`]), [P, "/r/projects", "/r", `${W}/a2`, W]);
  assert.deepEqual(projectFoldersOf(["/a"]), ["/a", "/"]);
});

const json = (terminal, bin) => JSON.stringify({ name: "pj", coordinator: { terminal, ...(bin === undefined ? {} : { bin }) } });

test("coordinatorProjectOf: coordinator.terminal が自分の project.json のフォルダと bin を出す", () => {
  const configs = [
    { folder: `${W}/a2`, text: null },
    { folder: W, text: null },
    { folder: "/r/projects/other", text: json("t9z", "/other/bin") },
    { folder: "/r/projects", text: "{ 壊れた" },
    { folder: P, text: json("t5b", "/mods/project-threads/bin") },
  ];
  assert.deepEqual(coordinatorProjectOf("t5b", configs), { folder: P, bin: "/mods/project-threads/bin" });
});

test("coordinatorProjectOf: 自分の project.json が無ければ null（ほかの coordinator の project・JSON でないもの・別の道具の project.json）", () => {
  const configs = [
    { folder: P, text: json("t9z", "/b") },
    { folder: "/r/projects", text: "{ 壊れた" },
    { folder: "/r", text: JSON.stringify({ name: "app" }) },
    { folder: "/", text: null },
  ];
  assert.equal(coordinatorProjectOf("t5b", configs), null);
});

test("coordinatorProjectOf: coordinator.bin が無ければ bin は null（pj を呼べない）", () => {
  assert.deepEqual(coordinatorProjectOf("t5b", [{ folder: P, text: json("t5b") }]), { folder: P, bin: null });
  assert.deepEqual(coordinatorProjectOf("t5b", [{ folder: P, text: json("t5b", "") }]), { folder: P, bin: null });
});

const ok = (data) => ({ code: 0, stdout: `${JSON.stringify(data, null, 2)}\n`, stderr: "" });
const listing = (more = {}) => ({
  version: 1,
  project: P,
  watch: W,
  tabs: { 要対応: 1, 作業中: 0, 待ち: 2, 対応完了: 3 },
  threads: [
    { id: "x1", tab: "要対応", terminal: "a1", status: "blocked" },
    { id: "x2", tab: "対応完了", terminal: null, status: null },
  ],
  ...more,
});

test("listingOf: tabs を鍵の順に、watch と thread の terminal と一緒に出す", () => {
  assert.deepEqual(listingOf(ok(listing())), {
    listing: { tabs: [["要対応", 1], ["作業中", 0], ["待ち", 2], ["対応完了", 3]], watch: W, terminals: ["a1"] },
  });
});

test("listingOf: タブの名前と並びは pj ls の tabs から取る（my-agents はタブの名前を持たない）", () => {
  const { listing: got } = listingOf(ok(listing({ tabs: { 乙: 4, 甲: 0 } })));
  assert.deepEqual(got.tabs, [["乙", 4], ["甲", 0]]);
  assert.equal(countsLabel(got.tabs), "4/0");
  assert.equal(countsTip(got.tabs), "乙 4 / 甲 0");
});

test("listingOf: 件数は tabs をそのまま使い、threads の様子から数え直さない", () => {
  // threads には作業中の thread が 2 つあるが、tabs の作業中は 0
  const threads = [{ id: "x1", terminal: "a1", status: "working" }, { id: "x2", terminal: "a2", status: "working" }];
  const { listing: got } = listingOf(ok(listing({ threads })));
  assert.equal(countsLabel(got.tabs), "1/0/2/3");
});

test("listingOf: 失敗・読めない出力は、0 件に見せず理由を返す", () => {
  assert.deepEqual(listingOf({ code: 1, stdout: "", stderr: "thread の terminal の様子を host から読めませんでした: refused\n" }), {
    error: "pj ls が終了コード 1 で終わりました: thread の terminal の様子を host から読めませんでした: refused",
  });
  assert.match(listingOf({ code: 0, stdout: "タブ\t見出し\n", stderr: "" }).error, /^pj ls の出力を JSON として読めません: /);
  assert.equal(listingOf(ok(listing({ version: 2 }))).error, "pj ls の出力の version が 2 です（読めるのは 1）");
  assert.equal(listingOf(ok({ ...listing(), version: undefined })).error, "pj ls の出力の version が undefined です（読めるのは 1）");
  assert.equal(listingOf(ok(listing({ tabs: {} }))).error, "pj ls の出力に tabs（タブごとの数）がありません");
  assert.equal(listingOf(ok(listing({ tabs: { 要対応: "1" } }))).error, "pj ls の出力に tabs（タブごとの数）がありません");
  assert.equal(listingOf(ok(listing({ threads: undefined }))).error, "pj ls の出力に threads がありません");
});

test("listingOf: watch を出さない古い版の pj は、version が 1 でも読めないとする", () => {
  const { watch, ...old } = listing();
  assert.equal(listingOf(ok(old)).error, "pj ls の出力に watch（監視するフォルダ）がありません。coordinator の bin/ が古い版です");
  assert.equal(listingOf(ok(listing({ watch: "w" }))).error, "pj ls の出力に watch（監視するフォルダ）がありません。coordinator の bin/ が古い版です");
});

test("countsLabel・countsTip: 0 の項目も 0 で出す", () => {
  const tabs = [["要対応", 0], ["作業中", 0], ["待ち", 0], ["対応完了", 6]];
  assert.equal(countsLabel(tabs), "0/0/0/6");
  assert.equal(countsTip(tabs), "要対応 0 / 作業中 0 / 待ち 0 / 対応完了 6");
});

test("signatureOf: watch の下の terminal の address・state・status・report.at で変わり、外の terminal では変わらない", () => {
  const thread = { address: "a1", state: "live", status: "working", cwd: `${W}/x1`, labels: {} };
  const outside = [
    { address: "c1", state: "live", status: "idle", cwd: P },
    { address: "c2", state: "live", status: "idle", cwd: `${W}2/x1` },
    { address: "c3", state: "live", status: "idle", cwd: W },
  ];
  const base = signatureOf(W, [thread, ...outside]);
  assert.equal(signatureOf(W, [thread, ...outside.map((x) => ({ ...x, status: "working" }))]), base);
  assert.notEqual(signatureOf(W, [{ ...thread, status: "done" }, ...outside]), base);
  assert.notEqual(signatureOf(W, [{ ...thread, state: "exited" }, ...outside]), base);
  assert.notEqual(signatureOf(W, [{ ...thread, address: "a9" }, ...outside]), base);
  assert.notEqual(signatureOf(W, [{ ...thread, labels: { "report.at": "2026-12-23T00:00:00Z" } }, ...outside]), base);
  assert.notEqual(signatureOf(W, outside), base);
});

test("unlistedTerminalsOf: watch の下で動いていて、pj ls の threads にまだ出ていない terminal", () => {
  const { listing: got } = listingOf(ok(listing()));
  const all = [
    { address: "a1", state: "live", cwd: `${W}/x1` }, // 出ている
    { address: "a3", state: "live", cwd: `${W}/x3` }, // 記録が書かれる前
    { address: "a4", state: "exited", cwd: `${W}/x4` }, // 終わった
    { address: "c1", state: "live", cwd: P }, // 報告の遅れの見張り（watch の外）
  ];
  assert.deepEqual(unlistedTerminalsOf(got, all), ["a3"]);
  assert.deepEqual(unlistedTerminalsOf(got, all.filter((x) => x.address !== "a3")), []);
});
