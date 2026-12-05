import { test } from "node:test";
import assert from "node:assert/strict";
import { applyHcMessage, readTriggers, threadIdOfCwd, listTerminal } from "../lib/hc-terminals.mjs";

const P = "/repo/.local/hc-projects/p";
const term = (address, id, extra = {}) => ({ address, cwd: `${P}/threads/${id}`, state: "live", status: null, labels: {}, argv: ["claude"], ...extra });
const event = (type, terminal, data = {}) => ({ jsonrpc: "2.0", method: "event", params: { type, terminal, data, seq: 1 } });

test("thread の id は cwd が <project>/threads/<id> の terminal だけから取る", () => {
  assert.equal(threadIdOfCwd(P, `${P}/threads/t12`), "t12");
  assert.equal(threadIdOfCwd(P, `${P}/threads/t12/sub`), "t12");
  assert.equal(threadIdOfCwd(P, `${P}/threads/.deleted`), null);
  assert.equal(threadIdOfCwd(P, P), null);
  assert.equal(threadIdOfCwd(P, undefined), null);
});

test("写しは project の thread の terminal だけを持ち、status の object を state の文字列にする", () => {
  const { table, changed } = applyHcMessage(new Map(), { channel: null, seq: 1, terminals: [
    term("t1", "t001", { status: { app: "claude-code", state: "blocked", msg: "x" } }),
    { address: "t2", cwd: "/elsewhere", state: "live", labels: {} },
  ] }, P);
  assert.equal(changed, true);
  assert.deepEqual([...table.keys()], ["t1"]);
  assert.deepEqual(table.get("t1"), { address: "t1", state: "live", status: "blocked", labels: {}, cwd: `${P}/threads/t001` });
});

test("差分: created・status・labels・finished・removed を当て、ほかの terminal と関係ない種類は無視する", () => {
  let { table } = applyHcMessage(new Map(), { terminals: [] }, P);
  ({ table } = applyHcMessage(table, event("created", "t1", term("t1", "t001")), P));
  assert.equal(table.get("t1").state, "live");
  ({ table } = applyHcMessage(table, event("status", "t1", { status: { app: "claude-code", state: "working" }, status_ms: 1 }), P));
  assert.equal(table.get("t1").status, "working");
  ({ table } = applyHcMessage(table, event("labels", "t1", { labels: { report: "done", "report.at": "2026-12-05T00:00:00Z" } }), P));
  assert.equal(table.get("t1").labels.report, "done");
  const same = applyHcMessage(table, event("turn", "t1", { turn: 3 }), P);
  assert.equal(same.changed, false);
  assert.equal(applyHcMessage(table, event("status", "t9", { status: { state: "working" } }), P).changed, false);
  assert.equal(applyHcMessage(table, event("created", "t9", { address: "t9", cwd: "/elsewhere" }), P).changed, false);
  ({ table } = applyHcMessage(table, event("finished", "t1", { exit_code: 0 }), P));
  assert.equal(table.get("t1").state, "finished");
  assert.equal(table.get("t1").status, null);
  ({ table } = applyHcMessage(table, event("removed", "t1"), P));
  assert.equal(table.size, 0);
  assert.equal(applyHcMessage(table, { jsonrpc: "2.0", method: "heartbeat", params: { seq: 2 } }, P).changed, false);
});

test("取りこぼしの後の新しい写しで表を置き換える", () => {
  const { table } = applyHcMessage(new Map([["t1", listTerminal(term("t1", "t001"))]]), { jsonrpc: "2.0", method: "missed", params: { terminals: [term("t2", "t002")] } }, P);
  assert.deepEqual([...table.keys()], ["t2"]);
});

test("報告の時刻のラベルが変わった thread と新しく出た thread を、ファイルを読み直すきっかけにする", () => {
  const prev = new Map([["t1", listTerminal(term("t1", "t001", { labels: { "report.at": "a" } }))], ["t2", listTerminal(term("t2", "t002"))]]);
  const next = new Map([
    ["t1", listTerminal(term("t1", "t001", { labels: { "report.at": "b" } }))],
    ["t2", listTerminal(term("t2", "t002", { status: { state: "working" } }))],
    ["t3", listTerminal(term("t3", "t003"))],
  ]);
  assert.deepEqual(readTriggers(prev, next, P), [{ id: "t001", why: "report" }, { id: "t003", why: "new" }]);
});
