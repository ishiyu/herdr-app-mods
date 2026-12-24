import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRefs, mentions, activeEvidence, buildStatus, countsOf, bandsOf, graphOf, waitingOn, labelOf, missingRefs, refsOf } from "../src/umbrella-model.js";
import { collect, write } from "../src/bin/umbrella-status.mjs";

const R = "o/app";

test("parseRefs は Blocked by・Stacked on の - #N と ## 依存 の 依存: #N を読み、コードブロックと他の節は読まない", () => {
  const body = [
    "## Blocked by", "- #10 理由", "- なし", "",
    "## Stacked on", "- #11", "",
    "## 依存", "依存: #12（説明 #99）", "- 依存: #13", "",
    "## 完了条件", "- #14 は読まない",
    "```", "## Blocked by", "- #15", "```",
  ].join("\n");
  assert.deepEqual(parseRefs(body), { blocked: [10], stacked: [11], depends: [12, 13] });
  assert.deepEqual(parseRefs(null), { blocked: [], stacked: [], depends: [] });
});

test("mentions は数字の区切りつきでだけ当たる", () => {
  assert.equal(mentions("implflow/9204", 9204), true);
  assert.equal(mentions("fix #92045", 9204), false);
  assert.equal(mentions("19204-x", 9204), false);
});

test("activeEvidence は閉じる PR・PR の branch 名と題名・ローカルの branch を根拠にし、別の repo の issue には PR と branch の名前を当てない", () => {
  const ctx = { projectRepo: R, openPrs: [{ number: 5, headRefName: "implflow/7", title: "x" }, { number: 6, headRefName: "y", title: "（#7 の一部）" }], branches: ["implflow/7", "main"] };
  assert.deepEqual(activeEvidence({ repo: R, number: 7, closingPrs: [{ number: 5, state: "OPEN" }] }, ctx), ["PR #5", "PR #6", "branch implflow/7"]);
  assert.deepEqual(activeEvidence({ repo: R, number: 8, closingPrs: [{ number: 9, state: "MERGED" }, { number: 10, state: "CLOSED" }] }, ctx), ["PR #9 merged（閉じ待ち）"]);
  assert.deepEqual(activeEvidence({ repo: "o/other", number: 7, closingPrs: [] }, ctx), []);
});

// 根 #1 → 機能 #2（Slice #3 #4 #5）、直下の #6（別の repo の #7 を GitHub の依存関係で待つ）
function sample() {
  const node = (number, extra) => ({ repo: R, number, title: `t${number}`, state: "OPEN", url: `u${number}`, depth: 2, children: [], closingPrs: [], blockedBy: [], body: "", ...extra });
  const nodes = [
    node(1, { depth: 0, children: [`${R}#2`, `${R}#6`] }),
    node(2, { depth: 1, parent: `${R}#1`, children: [`${R}#3`, `${R}#4`, `${R}#5`] }),
    node(3, { parent: `${R}#2`, state: "CLOSED" }),
    node(4, { parent: `${R}#2`, body: "## Stacked on\n- #3\n" }),
    node(5, { parent: `${R}#2`, body: "## Blocked by\n- #4\n## Stacked on\n- #4\n" }),
    node(6, { depth: 1, parent: `${R}#1`, blockedBy: [{ repo: "o/lib", number: 7, title: "t7", state: "OPEN", url: "u7" }] }),
  ];
  return buildStatus({ umbrella: `${R}#1`, projectRepo: R, nodes, openPrs: [], branches: ["implflow/4"], fetchedAt: "2026-12-14T00:00:00Z" });
}

test("buildStatus と集計: 子の無い issue だけを数え、開いた待ち先がある未完了を待ちに数える", () => {
  const s = sample();
  assert.equal(s.issues[`${R}#4`].progress, "active");
  assert.deepEqual(s.issues[`${R}#5`].blockedBy, [{ key: `${R}#4`, source: "body" }]);
  assert.deepEqual(s.issues[`${R}#6`].blockedBy, [{ key: "o/lib#7", source: "github" }]);
  assert.equal(s.issues["o/lib#7"].inTree, false);
  assert.deepEqual(countsOf(s), { total: 4, done: 1, active: 1, todo: 2, waiting: 2 });
  assert.deepEqual(waitingOn(s, s.issues[`${R}#5`]).map((b) => b.key), [`${R}#4`]);
  const bands = bandsOf(s);
  assert.deepEqual(bands.map((b) => [b.key, b.items.map((i) => i.number)]), [[`${R}#2`, [3, 4, 5]], [null, [6]]]);
  assert.equal(labelOf(s, "o/lib#7"), "lib#7");
  assert.equal(labelOf(s, `${R}#5`), "#5");
});

test("graphOf: 開いた issue どうしの辺だけを描き、待ち先を左の段に置く。閉じた積む先は描かない", () => {
  const g = graphOf(sample());
  assert.deepEqual(g.lines.map((l) => `${l.from}>${l.to}:${l.kind}`).sort(),
    [`${R}#4>${R}#5:blocked`, `${R}#4>${R}#5:stacked`, `o/lib#7>${R}#6:blocked`].sort());
  const x = Object.fromEntries(g.nodes.map((n) => [n.key, n.x]));
  assert.ok(x[`${R}#4`] < x[`${R}#5`]);
  assert.ok(x["o/lib#7"] < x[`${R}#6`]);
  assert.deepEqual(g.isolated.map((i) => i.number), []);
});

test("graphOf は本文の依存が循環していても止まる", () => {
  const node = (number, blocked) => ({ repo: R, number, title: "", state: "OPEN", url: "", depth: 1, children: [], body: `## Blocked by\n- #${blocked}\n` });
  const s = buildStatus({ umbrella: `${R}#1`, projectRepo: R, nodes: [{ ...node(1, 0), body: "", children: [`${R}#2`, `${R}#3`] }, node(2, 3), node(3, 2)], fetchedAt: "x" });
  assert.equal(graphOf(s).lines.length, 2);
});

test("missingRefs は木にも GitHub の依存関係の先にも無い番号だけを返す", () => {
  const nodes = [{ repo: R, number: 1, body: "## Blocked by\n- #2\n- #9\n", blockedBy: [{ repo: R, number: 9 }] }, { repo: R, number: 2, body: "" }];
  assert.deepEqual(missingRefs([...nodes, { repo: R, number: 3, body: "## Stacked on\n- #8\n" }]), [{ repo: R, number: 8 }]);
});

test("refsOf は番号を指している issue と節をすべて返し、別の repo の同じ番号には当てない", () => {
  const body = "## Blocked by\n- #8\n## Stacked on\n- #8\n";
  const nodes = [{ repo: R, number: 1, body }, { repo: R, number: 2, body: "## 依存\n依存: #8\n" }, { repo: "o/lib", number: 3, body }];
  assert.deepEqual(refsOf(nodes, `${R}#8`), [{ from: `${R}#1`, kind: "blocked" }, { from: `${R}#1`, kind: "stacked" }, { from: `${R}#2`, kind: "depends" }]);
});

// gh api graphql は、応答に errors があると、応答を標準出力に出したうえで失敗の終了コードを返す
const ghFailure = (message, stdout) => Object.assign(new Error(`gh api graphql が失敗しました: gh: ${message}`), { stdout });

// GraphQL の問い合わせの alias（a0, a1…）と番号から、偽の応答を組む。db の pr: true は PR で、issue(number:) では引けない
function fakeGh(db, calls) {
  return async (args) => {
    calls.push(args.slice(0, 2).join(" "));
    if (args[0] === "pr") return JSON.stringify([{ number: 50, title: "x", headRefName: "implflow/3" }]);
    const q = args[3];
    const data = {};
    const errors = [];
    for (const [, i, owner, name, field, number] of q.matchAll(/a(\d+): repository\(owner:"([^"]+)", name:"([^"]+)"\)\{ (issue|issueOrPullRequest)\(number:(\d+)\)/g)) {
      const it = db[`${owner}/${name}#${number}`];
      const got = it && !(field === "issue" && it.__typename === "PullRequest") ? it : null;
      data[`a${i}`] = { [field]: got };
      if (!got) errors.push({ type: "NOT_FOUND", path: [`a${i}`, field], message: `no #${number}` });
    }
    if (errors.length) throw ghFailure(errors[0].message, JSON.stringify({ data, errors }));
    return JSON.stringify({ data });
  };
}
const gqlIssue = (repo, number, extra = {}) => ({
  number, title: `t${number}`, state: "OPEN", stateReason: null, url: `u${number}`, body: "", repository: { nameWithOwner: repo },
  assignees: { nodes: [] }, labels: { nodes: [] }, blockedBy: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] },
  subIssues: { totalCount: 0, nodes: [] }, ...extra,
});

test("collect は木を段ごとに取り、本文が指す木の外の issue を 1 回で取り、消えた子を引けない参照に残す", async () => {
  const sub = (...ns) => ({ totalCount: ns.length, nodes: ns.map((n) => ({ number: n, repository: { nameWithOwner: R } })) });
  const db = {
    [`${R}#1`]: gqlIssue(R, 1, { subIssues: sub(2, 3, 404) }),
    [`${R}#2`]: gqlIssue(R, 2, { state: "CLOSED" }),
    [`${R}#3`]: gqlIssue(R, 3, { body: "## Blocked by\n- #70\n" }),
    [`${R}#70`]: { number: 70, title: "外", state: "OPEN", url: "u70", repository: { nameWithOwner: R } },
  };
  const calls = [];
  const { status, bodies } = await collect({ umbrella: `${R}#1`, projectRepo: R, gh: fakeGh(db, calls), branches: [], now: () => "T" });
  assert.deepEqual(calls, ["api graphql", "api graphql", "api graphql", "pr list"]);
  assert.deepEqual(Object.keys(status.issues).sort(), [`${R}#1`, `${R}#2`, `${R}#3`, `${R}#70`].sort());
  assert.equal(status.issues[`${R}#70`].inTree, false);
  assert.equal(status.issues[`${R}#3`].progress, "active");
  assert.equal(bodies[`${R}#3`], "## Blocked by\n- #70\n");
  assert.equal(status.fetchedAt, "T");
  assert.deepEqual(status.unresolved, [{ from: `${R}#1`, kind: "child", key: `${R}#404`, reason: "no #404" }]);
});

test("collect は本文が指す PR を状態つきで出し、開いている PR だけを待ちに数える。引けない番号は参照元と節を残して続ける", async () => {
  const sub = (...ns) => ({ totalCount: ns.length, nodes: ns.map((n) => ({ number: n, repository: { nameWithOwner: R } })) });
  const pr = (number, state) => ({ __typename: "PullRequest", number, title: `p${number}`, state, isDraft: false, url: `u${number}`, repository: { nameWithOwner: R } });
  const db = {
    [`${R}#1`]: gqlIssue(R, 1, { subIssues: sub(12, 13) }),
    [`${R}#12`]: gqlIssue(R, 12, { body: "## Blocked by\n- #80 見た目の story（PR）\n- #999\n" }),
    [`${R}#13`]: gqlIssue(R, 13, { body: "## Blocked by\n- #81\n## Stacked on\n- #999\n" }),
    [`${R}#80`]: pr(80, "MERGED"), [`${R}#81`]: pr(81, "OPEN"),
  };
  const { status } = await collect({ umbrella: `${R}#1`, projectRepo: R, gh: fakeGh(db, []), now: () => "T" });
  assert.deepEqual([status.issues[`${R}#80`].pr, status.issues[`${R}#80`].state], [true, "MERGED"]);
  assert.equal(labelOf(status, `${R}#80`), "PR #80");
  assert.deepEqual(waitingOn(status, status.issues[`${R}#12`]), []);
  assert.deepEqual(waitingOn(status, status.issues[`${R}#13`]).map((b) => b.key), [`${R}#81`]);
  assert.deepEqual(countsOf(status), { total: 2, done: 0, active: 0, todo: 2, waiting: 1 });
  assert.deepEqual(graphOf(status).lines.map((l) => `${l.from}>${l.to}`), [`${R}#81>${R}#13`]);
  assert.deepEqual(status.unresolved, [
    { from: `${R}#12`, kind: "blocked", key: `${R}#999`, reason: "no #999" },
    { from: `${R}#13`, kind: "stacked", key: `${R}#999`, reason: "no #999" },
  ]);
  assert.equal(labelOf(status, `${R}#999`), "#999");
});

test("collect は読めない repo の子と依存の先（null で返る）を引けない参照に残して続ける", async () => {
  const root = gqlIssue(R, 1, { subIssues: { totalCount: 1, nodes: [null] }, blockedBy: { nodes: [null] } });
  const errors = ["subIssues", "blockedBy"].map((f) => ({ type: "FORBIDDEN", path: ["a0", "issue", f, "nodes", 0], message: f }));
  const gh = async (args) => {
    if (args[0] === "pr") return "[]";
    throw ghFailure("x", JSON.stringify({ data: { a0: { issue: root } }, errors }));
  };
  const { status } = await collect({ umbrella: `${R}#1`, projectRepo: R, gh, now: () => "T" });
  assert.deepEqual(status.unresolved.map((u) => [u.kind, u.key]), [["child", null], ["github", null]]);
  assert.deepEqual(status.truncated, []);
});

test("collect は根が無いときと、番号と関係の無い gh の失敗で止まる", async () => {
  const run = (gh) => collect({ umbrella: `${R}#1`, projectRepo: R, gh, now: () => "T" });
  await assert.rejects(run(fakeGh({}, [])), /がありません（no #1）/);
  await assert.rejects(run(async () => JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "x" }] })), /GraphQL の誤り/);
  const data = { a0: { issue: gqlIssue(R, 1) } };
  const failures = {
    通信: ["connection refused", ""],
    認証: ["Bad credentials (HTTP 401)", JSON.stringify({ message: "Bad credentials", status: "401" })],
    回数の上限: ["API rate limit exceeded", JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "x" }] })],
    "番号の誤りに混ざった別の誤り": ["timeout", JSON.stringify({ data, errors: [{ type: "NOT_FOUND", path: ["a0", "issue"] }, { message: "timeout" }] })],
    "誤りの無い応答での失敗": ["unknown", JSON.stringify({ data })],
  };
  for (const [name, [message, stdout]] of Object.entries(failures)) {
    await assert.rejects(run(async () => { throw ghFailure(message, stdout); }), (e) => e.message.includes(message), name);
  }
});

test("write は status.json を置き換え、本文を issue ごとに書いて、木から外れた本文を消す", async () => {
  const dir = mkdtempSync(join(tmpdir(), "umbrella-"));
  mkdirSync(join(dir, "umbrella", "bodies"), { recursive: true });
  writeFileSync(join(dir, "umbrella", "bodies", "o__app__99.md"), "old");
  await write(dir, { status: { fetchedAt: "T" }, bodies: { [`${R}#1`]: "b1" } });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "umbrella", "status.json"), "utf8")), { fetchedAt: "T" });
  assert.deepEqual(readdirSync(join(dir, "umbrella", "bodies")), ["o__app__1.md"]);
  assert.deepEqual(readdirSync(join(dir, "umbrella")).sort(), ["bodies", "status.json"]);
});

// node は import.meta.url を symlink を解いたパスにする。入口の判定がそれと argv[1] をそのまま比べると、main を呼ばずに
// status.json を書かず 0 で終わる。main が動いたことは、GitHub に触れる前の umbrella の未登録の止まり方で見る。
// 本番と同じく node で起こす。bun は argv[1] も symlink を解いたパスにするので、bun test の下の process.execPath で起こすと
// 入口の判定が崩れても通ってしまう
test("bin のフォルダへの symlink を通したパスで呼んでも、main が動く", () => {
  const t = mkdtempSync(join(tmpdir(), "umbrella-"));
  writeFileSync(join(t, "project.json"), "{}");
  const link = join(t, "bin-link");
  symlinkSync(fileURLToPath(new URL("../src/bin", import.meta.url)), link);
  const r = spawnSync("node", [join(link, "umbrella-status.mjs"), t], { encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /umbrella が登録されていません/);
});
