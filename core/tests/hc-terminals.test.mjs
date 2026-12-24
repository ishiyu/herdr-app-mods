import { test } from "node:test";
import assert from "node:assert/strict";
import { applyHcMessage, listTerminal } from "../src/bin/hc-terminals.mjs";

const P = "/repo/.local/local-projects/p";
const term = (address, cwd, extra = {}) => ({ address, cwd, state: "live", status: null, labels: {}, argv: ["claude"], ...extra });
const event = (type, terminal, data = {}) => ({ jsonrpc: "2.0", method: "event", params: { type, terminal, data, seq: 1 } });

test("写しは host の terminal を全部持ち（project で絞らない）、status の object を state の文字列にする", () => {
  const { table, changed } = applyHcMessage(new Map(), { channel: null, seq: 1, terminals: [
    term("t1", `${P}/threads/t001`, { status: { app: "claude-code", state: "blocked", msg: "x" } }),
    term("t2", "/elsewhere", { state: "finished" }),
  ] });
  assert.equal(changed, true);
  assert.deepEqual([...table.values()], [
    { address: "t1", state: "live", status: "blocked", cwd: `${P}/threads/t001` },
    { address: "t2", state: "finished", status: null, cwd: "/elsewhere" },
  ]);
});

test("差分: created・status・finished・lost・restarted・removed を当て、知らない terminal と一覧に出さない種類は無視する", () => {
  let { table } = applyHcMessage(new Map(), { terminals: [] });
  ({ table } = applyHcMessage(table, event("created", "t1", term("t1", "/somewhere"))));
  assert.deepEqual(table.get("t1"), { address: "t1", state: "live", status: null, cwd: "/somewhere" });
  ({ table } = applyHcMessage(table, event("status", "t1", { status: { app: "claude-code", state: "working" }, status_ms: 1 })));
  assert.equal(table.get("t1").status, "working");
  assert.equal(applyHcMessage(table, event("labels", "t1", { labels: { report: "done" } })).changed, false);
  assert.equal(applyHcMessage(table, event("turn", "t1", { turn: 3 })).changed, false);
  assert.equal(applyHcMessage(table, event("status", "t9", { status: { state: "working" } })).changed, false);
  ({ table } = applyHcMessage(table, event("lost", "t1")));
  assert.equal(table.get("t1").state, "lost");
  ({ table } = applyHcMessage(table, event("restarted", "t1")));
  assert.equal(table.get("t1").state, "live");
  ({ table } = applyHcMessage(table, event("finished", "t1", { exit_code: 0 })));
  assert.equal(table.get("t1").state, "finished");
  assert.equal(table.get("t1").status, null);
  ({ table } = applyHcMessage(table, event("removed", "t1")));
  assert.equal(table.size, 0);
  assert.equal(applyHcMessage(table, { jsonrpc: "2.0", method: "heartbeat", params: { seq: 2 } }).changed, false);
});

test("取りこぼしの後の新しい写しで表を置き換える", () => {
  const { table } = applyHcMessage(new Map([["t1", listTerminal(term("t1", "/a"))]]), { jsonrpc: "2.0", method: "missed", params: { terminals: [term("t2", "/b")] } });
  assert.deepEqual([...table.keys()], ["t2"]);
});

test("cwd の無い terminal は cwd を null にする（host_terminals と同じ形）", () => {
  assert.deepEqual(listTerminal({ address: "t1", state: "live", status: "idle" }), { address: "t1", state: "live", status: "idle", cwd: null });
});
