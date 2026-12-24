// host の層（src/lib/host.ts）。偽の hc を PATH の先頭に置き、渡す引数・終了コード 3 の扱い・hostTerminals の形・hc events の
// 読み替えを確かめる。bin のコマンドを通した呼ばれ方は tests/run.sh の偽物の hc（stubs/hc）で確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyHcMessage,
  hcEventsReader,
  HOST_SESSION_LABEL,
  hostAttach,
  hostEvents,
  hostFind,
  hostGet,
  hostKeys,
  hostKill,
  hostKillCaptured,
  hostLaunch,
  hostList,
  hostRemove,
  hostRunChild,
  hostScreen,
  hostSelf,
  hostSend,
  hostSendUnsigned,
  hostShowReport,
  hostStatus,
  hostTerminals,
  hostWait,
  listTerminal,
} from "../src/lib/host.ts";

// 偽の hc。呼ばれた引数をタブ区切りの 1 行で log に足し、HC_TERMINAL_ID を env に足す。応答は $FAKE_HC の下のファイルで決める:
//   get-<terminal>.json  hc get の stdout。無ければ not_found を出して 3 で終わる
//   out-<コマンド>        そのコマンドの stdout。exit-<コマンド> があれば、その中身の終了コードで終わり、stderr に理由を出す
const FAKE_HC = `#!/bin/bash
for a in "$@"; do printf '%s\\t' "$a"; done >> "$FAKE_HC/log"
echo >> "$FAKE_HC/log"
echo "\${HC_TERMINAL_ID-unset}" >> "$FAKE_HC/env"
if [[ "$1" == get ]]; then
  if [[ -f "$FAKE_HC/get-$2.json" ]]; then cat "$FAKE_HC/get-$2.json"; exit 0; fi
  echo '{"error":{"kind":"not_found"}}'
  exit 3
fi
if [[ -f "$FAKE_HC/out-$1" ]]; then cat "$FAKE_HC/out-$1"; fi
if [[ -f "$FAKE_HC/exit-$1" ]]; then echo "hc $1 failed" >&2; exit "$(cat "$FAKE_HC/exit-$1")"; fi
exit 0
`;

let fake = "";
const saved = { PATH: process.env.PATH, FAKE_HC: process.env.FAKE_HC, HC_TERMINAL_ID: process.env.HC_TERMINAL_ID };

beforeEach(() => {
  fake = mkdtempSync(join(tmpdir(), "host-"));
  writeFileSync(join(fake, "hc"), FAKE_HC);
  chmodSync(join(fake, "hc"), 0o755);
  writeFileSync(join(fake, "log"), "");
  process.env.PATH = `${fake}:${saved.PATH}`;
  process.env.FAKE_HC = fake;
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// 偽の hc が記録した引数の一覧
function calls(): string[][] {
  return readFileSync(join(fake, "log"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replace(/\t$/, "").split("\t"));
}

const put = (name: string, text: string) => writeFileSync(join(fake, name), text);

test("各関数は _host.sh の同じ名前の関数と同じ引数で hc を呼ぶ", () => {
  put("out-run", '{"address":"t5"}\n');
  put("out-ls", '{"terminals":[]}\n');
  put("out-read", "画面\n");
  hostGet("t1");
  hostScreen("t1");
  hostKeys("t1", "ctrl+s");
  hostSend("t1", "本文");
  hostSend("t1", "本文", 30);
  hostWait("t1", 10);
  hostLaunch("/work", "s-1", ["claude", "--model", "opus"]);
  hostRunChild("/work", ["watch", "p"]);
  hostRunChild("/work", ["watch", "p"], true);
  hostFind("s-1");
  hostList();
  hostAttach("t1");
  hostKill("t1");
  hostRemove("t1");
  hostShowReport("t1", "done", "2026-01-01T00:00:00Z");
  hostShowReport("t1");
  assert.deepEqual(calls(), [
    ["get", "t1", "--json"],
    ["read", "t1", "--lines", "0"],
    ["keys", "t1", "ctrl+s"],
    ["send", "t1", "本文"],
    ["send", "--wait", "--timeout", "30", "t1", "本文"],
    ["wait", "t1", "--timeout", "10"],
    ["run", "--bg", "--json", "--outlive-parent", "--cwd", "/work", "--label", `${HOST_SESSION_LABEL}=s-1`, "--", "claude", "--model", "opus"],
    ["run", "--bg", "--no-notify", "--json", "--cwd", "/work", "--", "watch", "p"],
    ["run", "--bg", "--rm", "--no-notify", "--json", "--cwd", "/work", "--", "watch", "p"],
    ["ls", "--json", "--label", "thread.session=s-1"],
    ["ls", "--json"],
    ["attach", "t1"],
    ["kill", "t1"],
    ["rm", "t1"],
    ["label", "t1", "report=done", "report.at=2026-01-01T00:00:00Z"],
    ["label", "t1", "report=", "report.at="],
  ]);
});

test("hostKill は stdout に ignore を渡すと hc の出力を捨て、渡さなければ通す", () => {
  put("out-kill", '{"ok":true}\n');
  const host = fileURLToPath(new URL("../src/lib/host.ts", import.meta.url));
  // hc の stdout は呼び出し元の stdout に出るので、子のプロセスで呼んで子の stdout を見る
  const killOutput = (args: string) => {
    writeFileSync(join(fake, "kill.ts"), `import { hostKill } from ${JSON.stringify(host)};\nhostKill(${args});\n`);
    return execFileSync(process.execPath, [join(fake, "kill.ts")], { encoding: "utf8" });
  };
  assert.equal(killOutput('"t1", "ignore"'), "");
  assert.equal(killOutput('"t1"'), '{"ok":true}\n');
});

test("hostKillCaptured・hostRemoveCaptured は hc の出力を呼び出し元の stdout に流さず、失敗したときだけ stdout と stderr を返す", () => {
  put("out-kill", '{"address":"t1","state":"finished"}\n');
  put("out-rm", '{"error":{"kind":"still_running"}}\n');
  put("exit-rm", "1");
  const host = fileURLToPath(new URL("../src/lib/host.ts", import.meta.url));
  // 子のプロセスで呼び、子の stdout に hc の出力が出ていないことと、返した値を見る
  writeFileSync(
    join(fake, "captured.ts"),
    `import { hostKillCaptured, hostRemoveCaptured } from ${JSON.stringify(host)};\n` +
      `process.stderr.write(JSON.stringify([hostKillCaptured("t1"), hostRemoveCaptured("t1")]));\n`,
  );
  const child = spawnSync(process.execPath, [join(fake, "captured.ts")], { encoding: "utf8" });
  assert.equal(child.stdout, "");
  assert.deepEqual(JSON.parse(child.stderr), [
    { ok: true },
    { ok: false, code: 1, output: '{"error":{"kind":"still_running"}}\nhc rm failed' },
  ]);
  assert.deepEqual(calls().slice(-2), [
    ["kill", "t1"],
    ["rm", "t1"],
  ]);
});

// cleanup は要約の claude -p も起動するので、呼び出し元とみなす terminal は hc kill の 1 回にだけ渡り、process.env に残らないこと
test("hostKillCaptured は caller をその hc kill の HC_TERMINAL_ID にだけ渡し、省くか空なら環境のまま呼ぶ", () => {
  delete process.env.HC_TERMINAL_ID;
  hostKillCaptured("t1", "t9");
  assert.equal(process.env.HC_TERMINAL_ID, undefined);
  hostKillCaptured("t1");
  process.env.HC_TERMINAL_ID = "t7";
  hostKillCaptured("t1", "");
  hostKillCaptured("t1");
  assert.equal(process.env.HC_TERMINAL_ID, "t7");
  assert.deepEqual(readFileSync(join(fake, "env"), "utf8").split("\n").filter(Boolean), ["t9", "unset", "t7", "t7"]);
});

test("hostGet は terminal が無ければ終了コード 3 を返し、ほかの失敗はその終了コードを返す", () => {
  put("get-t1.json", '{"address":"t1","state":"live"}\n');
  assert.deepEqual(hostGet("t1"), { ok: true, json: '{"address":"t1","state":"live"}\n' });
  assert.deepEqual(hostGet("t2", "ignore"), { ok: false, code: 3 });
  put("exit-keys", "1");
  assert.deepEqual(hostKeys("t1", "enter"), { ok: false, code: 1 });
  assert.deepEqual(hostScreen("t9"), { ok: true, screen: "" });
});

test("hostStatus は agent の状態を文字列で返し、無ければ空、terminal が無ければ 3 で失敗する", () => {
  put("get-t1.json", '{"status":{"app":"claude-code","state":"blocked"}}');
  put("get-t2.json", '{"status":null}');
  assert.deepEqual(hostStatus("t1"), { ok: true, status: "blocked" });
  assert.deepEqual(hostStatus("t2"), { ok: true, status: "" });
  assert.deepEqual(hostStatus("t3"), { ok: false, code: 3 });
});

test("hostLaunch は番号を返し、失敗したら hc の出力を返す", () => {
  put("out-run", '{"address":"t5"}\n');
  assert.deepEqual(hostLaunch("/w", "s", ["claude"]), { ok: true, address: "t5" });
  put("out-run", '{"error":{"kind":"unavailable"}}\n');
  put("exit-run", "1");
  assert.deepEqual(hostLaunch("/w", "s", ["claude"]), { ok: false, output: '{"error":{"kind":"unavailable"}}' });
});

test("hostFind・hostList は動いている terminal を返し、hostList は空の出力を 1 つも無いと読まずに失敗する", () => {
  put("out-ls", JSON.stringify({ terminals: [{ address: "t1", cwd: "/a", state: "live" }, { address: "t2", state: "finished" }, { address: "t3", state: "live" }] }));
  assert.deepEqual(hostFind("s"), { ok: true, addresses: ["t1", "t2", "t3"] });
  assert.deepEqual(hostList(), { ok: true, terminals: [{ address: "t1", cwd: "/a" }, { address: "t3", cwd: "" }] });
  put("out-ls", "");
  assert.equal(hostList().ok, false);
});

test("hostTerminals は渡した terminal のうち一覧にあるものだけを読み、読む間に無くなったもの（3）は飛ばして一覧の形で返す", () => {
  put("out-ls", JSON.stringify({ terminals: [{ address: "t1" }, { address: "t2" }, { address: "t3" }] }));
  put("get-t1.json", JSON.stringify({ address: "t1", state: "live", status: { app: "claude-code", state: "idle" }, cwd: "/p/threads/t001", foreground: {} }));
  put("get-t3.json", JSON.stringify({ address: "t3", state: "live" }));
  assert.deepEqual(hostTerminals(["t1", "t2", "t9"]), {
    ok: true,
    terminals: [{ address: "t1", state: "live", status: "idle", cwd: "/p/threads/t001" }],
  });
  assert.deepEqual(calls().map((c) => c.slice(0, 2)), [["ls", "--json"], ["get", "t1"], ["get", "t2"]]);
  assert.deepEqual(hostTerminals([]), { ok: true, terminals: [] });
  put("exit-ls", "1");
  assert.deepEqual(hostTerminals(["t1"]), { ok: false, code: 1 });
});

test("hostSelf は HC_TERMINAL_ID を返し、無ければ null。hostSendUnsigned の後に起動した hc には HC_TERMINAL_ID が渡らない", () => {
  process.env.HC_TERMINAL_ID = "t7";
  assert.equal(hostSelf(), "t7");
  hostSend("t1", "a");
  hostSendUnsigned();
  assert.equal(hostSelf(), null);
  hostSend("t1", "b");
  assert.deepEqual(readFileSync(join(fake, "env"), "utf8").split("\n").filter(Boolean), ["t7", "unset"]);
});

test("hostEvents は変わるたびに一覧を渡し、hc が 0 で終わっても失敗の終了コードで終える", async () => {
  put(
    "out-events",
    [
      JSON.stringify({ terminals: [{ address: "t1", state: "live", status: null, cwd: "/a" }] }),
      JSON.stringify({ jsonrpc: "2.0", method: "heartbeat", params: { seq: 2 } }),
      JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "finished", terminal: "t1", data: {} } }),
    ].join("\n"),
  );
  const seen: unknown[] = [];
  assert.equal(await hostEvents((terminals) => seen.push(terminals)), 1);
  assert.deepEqual(seen, [
    [{ address: "t1", state: "live", status: null, cwd: "/a" }],
    [{ address: "t1", state: "finished", status: null, cwd: "/a" }],
  ]);
  put("exit-events", "4");
  assert.equal(await hostEvents(() => {}), 4);
});

// --- hc の行の読み替え

const P = "/repo/.local/local-projects/p";
const term = (address: string, cwd: string, extra = {}) => ({ address, cwd, state: "live", status: null, labels: {}, argv: ["claude"], ...extra });
const event = (type: string, terminal: string, data = {}) => ({ jsonrpc: "2.0", method: "event", params: { type, terminal, data, seq: 1 } });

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
  assert.equal(table.get("t1")?.status, "working");
  assert.equal(applyHcMessage(table, event("labels", "t1", { labels: { report: "done" } })).changed, false);
  assert.equal(applyHcMessage(table, event("turn", "t1", { turn: 3 })).changed, false);
  assert.equal(applyHcMessage(table, event("status", "t9", { status: { state: "working" } })).changed, false);
  ({ table } = applyHcMessage(table, event("lost", "t1")));
  assert.equal(table.get("t1")?.state, "lost");
  ({ table } = applyHcMessage(table, event("restarted", "t1")));
  assert.equal(table.get("t1")?.state, "live");
  ({ table } = applyHcMessage(table, event("finished", "t1", { exit_code: 0 })));
  assert.equal(table.get("t1")?.state, "finished");
  assert.equal(table.get("t1")?.status, null);
  ({ table } = applyHcMessage(table, event("removed", "t1")));
  assert.equal(table.size, 0);
  assert.equal(applyHcMessage(table, { jsonrpc: "2.0", method: "heartbeat", params: { seq: 2 } }).changed, false);
});

test("取りこぼしの後の新しい写しで表を置き換える", () => {
  const { table } = applyHcMessage(new Map([["t1", listTerminal(term("t1", "/a"))]]), { jsonrpc: "2.0", method: "missed", params: { terminals: [term("t2", "/b")] } });
  assert.deepEqual([...table.keys()], ["t2"]);
});

test("cwd の無い terminal は cwd を null にする（hostTerminals と同じ形）", () => {
  assert.deepEqual(listTerminal({ address: "t1", state: "live", status: "idle" }), { address: "t1", state: "live", status: "idle", cwd: null });
});

test("hcEventsReader は一覧が前と変わったときだけ 1 行を返し、JSON でない行は飛ばす", () => {
  const read = hcEventsReader();
  const first = read(JSON.stringify({ terminals: [term("t1", "/a")] }));
  assert.equal(first?.line, '[{"address":"t1","state":"live","status":null,"cwd":"/a"}]');
  // 一覧に出る値が変わらない写しと heartbeat では返さない
  assert.equal(read(JSON.stringify({ terminals: [term("t1", "/a", { labels: { x: "1" } })] })), null);
  assert.equal(read(JSON.stringify({ method: "heartbeat" })), null);
  assert.equal(read("{書きかけ"), null);
  assert.deepEqual(read(JSON.stringify(event("lost", "t1")))?.terminals, [{ address: "t1", state: "lost", status: null, cwd: "/a" }]);
});
