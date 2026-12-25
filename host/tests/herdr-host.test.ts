// host の hc 版（src/herdr/host.ts）。偽の hc を PATH の先頭に置き、渡す引数・終了コード 3 の扱い・hostTerminals の形・hc events の
// 読み替えを確かめる。bin のコマンドを通した呼ばれ方は tests/run.sh の偽物の hc（stubs/hc）で確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import host, { applyHcMessage, hcEventsReader, listTerminal } from "../src/herdr/host.ts";

const {
  HOST_SESSION_LABEL,
  hostAttach,
  hostEvents,
  hostFind,
  hostFindCommand,
  hostGet,
  hostKeys,
  hostKill,
  hostKillQuietly,
  hostLaunch,
  hostName,
  hostOpenList,
  hostOpenOverview,
  hostRunChild,
  hostScreen,
  hostSelf,
  hostSend,
  hostShowReport,
  hostStopCommand,
  hostStatus,
  hostTerminals,
  hostWait,
} = host;

// 偽の hc。呼ばれた引数をタブ区切りの 1 行で log に足し、HC_TERMINAL_ID を env に足す。応答は $FAKE_HC の下のファイルで決める:
//   get-<terminal>.json  hc get の stdout。無ければ not_found を出して 3 で終わる（exit-get があれば exit-get に従う）
//   out-<コマンド>        そのコマンドの stdout。exit-<コマンド> があれば、その中身の終了コードで終わり、stderr に理由を出す
//   err-<コマンド>        そのコマンドの stderr（exit-<コマンド> の理由の代わりにも出す）
//   hang-<コマンド>       あれば、子（/bin/sh）を起こして 60 秒待つ（hc が固まった形）。子の番号を hang-pid に書く
const FAKE_HC = `#!/bin/bash
for a in "$@"; do printf '%s\\t' "$a"; done >> "$FAKE_HC/log"
echo >> "$FAKE_HC/log"
echo "\${HC_TERMINAL_ID-unset}" >> "$FAKE_HC/env"
if [[ -f "$FAKE_HC/hang-$1" ]]; then /bin/sh -c 'echo $$ > "$1"; exec /bin/sleep 60' sh "$FAKE_HC/hang-pid"; fi
if [[ -f "$FAKE_HC/err-$1" ]]; then cat "$FAKE_HC/err-$1" >&2; elif [[ -f "$FAKE_HC/exit-$1" ]]; then echo "hc $1 failed" >&2; fi
if [[ "$1" == get && ! -f "$FAKE_HC/exit-get" ]]; then
  if [[ -f "$FAKE_HC/get-$2.json" ]]; then cat "$FAKE_HC/get-$2.json"; exit 0; fi
  echo '{"error":{"kind":"not_found"}}'
  exit 3
fi
if [[ -f "$FAKE_HC/out-$1" ]]; then cat "$FAKE_HC/out-$1"; fi
if [[ -f "$FAKE_HC/exit-$1" ]]; then exit "$(cat "$FAKE_HC/exit-$1")"; fi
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

// 偽の hc が hang-<コマンド> で起こした子の番号。書かれるまで待つ
async function hangingPid(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    if (existsSync(join(fake, "hang-pid"))) {
      const pid = Number(readFileSync(join(fake, "hang-pid"), "utf8").trim());
      if (pid > 0) return pid;
    }
    await sleep(100);
  }
  throw new Error("偽の hc が子を起こしていない");
}

// プロセスが 2 秒以内に終わったか。残っていれば止めてから false を返す
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await sleep(100);
  }
  process.kill(pid, "SIGKILL");
  return false;
}

// fn の間に process.stderr に書かれたもの
async function stderrOf(fn: () => Promise<unknown>): Promise<string> {
  const write = process.stderr.write;
  let written = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    written += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    await fn();
  } finally {
    process.stderr.write = write;
  }
  return written;
}

test("各関数は決まった引数で hc を呼ぶ", () => {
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
  hostAttach("t1");
  hostKill("t1");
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
    ["attach", "t1"],
    ["kill", "t1"],
    ["label", "t1", "report=done", "report.at=2026-01-01T00:00:00Z"],
    ["label", "t1", "report=", "report.at="],
  ]);
});

test("hostKill は stdout に ignore を渡すと hc の出力を捨て、渡さなければ通す", () => {
  put("out-kill", '{"ok":true}\n');
  const path = fileURLToPath(new URL("../src/herdr/host.ts", import.meta.url));
  // hc の stdout は呼び出し元の stdout に出るので、子のプロセスで呼んで子の stdout を見る
  const killOutput = (args: string) => {
    writeFileSync(join(fake, "kill.ts"), `import host from ${JSON.stringify(path)};\nhost.hostKill(${args});\n`);
    return execFileSync(process.execPath, [join(fake, "kill.ts")], { encoding: "utf8" });
  };
  assert.equal(killOutput('"t1", "ignore"'), "");
  assert.equal(killOutput('"t1"'), '{"ok":true}\n');
});

test("hostKillQuietly・hostRemoveCaptured は hc の出力を呼び出し元の stdout に流さず、失敗したときだけ stdout と stderr を返す", () => {
  put("out-kill", '{"address":"t1","state":"finished"}\n');
  put("out-rm", '{"error":{"kind":"still_running"}}\n');
  put("exit-rm", "1");
  const path = fileURLToPath(new URL("../src/herdr/host.ts", import.meta.url));
  // 子のプロセスで呼び、子の stdout に hc の出力が出ていないことと、返した値を見る
  writeFileSync(
    join(fake, "captured.ts"),
    `import host from ${JSON.stringify(path)};\n` +
      `process.stderr.write(JSON.stringify([host.hostKillQuietly("t1", "t9"), host.hostRemoveCaptured("t1")]));\n`,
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

// hc は親が自分で止めた子の終了だけを親に知らせないので、coordinator を呼び出し元にして止める。cleanup は要約の claude -p も
// 起動するので、coordinator は hc kill の 1 回にだけ渡り、process.env に残らないこと
test("hostKillQuietly は coordinator をその hc kill の HC_TERMINAL_ID にだけ渡し、coordinator が空なら環境のまま呼ぶ", () => {
  delete process.env.HC_TERMINAL_ID;
  hostKillQuietly("t1", "t9");
  assert.equal(process.env.HC_TERMINAL_ID, undefined);
  process.env.HC_TERMINAL_ID = "t7";
  hostKillQuietly("t1", "t9");
  hostKillQuietly("t1", "");
  hostKill("t1", "ignore");
  assert.equal(process.env.HC_TERMINAL_ID, "t7");
  assert.deepEqual(readFileSync(join(fake, "env"), "utf8").split("\n").filter(Boolean), ["t9", "t9", "t7", "t7"]);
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

test("hostFind は印の付いた terminal を返す", () => {
  put("out-ls", JSON.stringify({ terminals: [{ address: "t1", cwd: "/a", state: "live" }, { address: "t2", state: "finished" }, { address: "t3", state: "live" }] }));
  assert.deepEqual(hostFind("s"), { ok: true, addresses: ["t1", "t2", "t3"] });
});

test("hostTerminals は渡した terminal のうち一覧にあるものだけを読み、読む間に無くなったもの（3）は飛ばして一覧の形で返す", async () => {
  put("out-ls", JSON.stringify({ terminals: [{ address: "t1" }, { address: "t2" }, { address: "t3" }] }));
  put("get-t1.json", JSON.stringify({ address: "t1", state: "live", status: { app: "claude-code", state: "idle" }, cwd: "/p/threads/t001", foreground: {} }));
  put("get-t3.json", JSON.stringify({ address: "t3", state: "live" }));
  assert.deepEqual(await hostTerminals(["t1", "t2", "t9"], 10000), {
    ok: true,
    terminals: [{ address: "t1", state: "live", status: "idle", cwd: "/p/threads/t001" }],
  });
  assert.deepEqual(calls().map((c) => c.slice(0, 2)), [["ls", "--json"], ["get", "t1"], ["get", "t2"]]);
  // 渡した terminal が無ければ hc を呼ばない
  assert.deepEqual(await hostTerminals([], 10000), { ok: true, terminals: [] });
  assert.equal(calls().length, 3);
});

test("hostTerminals は hc が失敗したら、hc の stderr を理由に返す。stderr が空なら終了コードを理由にする", async () => {
  put("out-ls", JSON.stringify({ terminals: [{ address: "t1" }] }));
  put("get-t1.json", JSON.stringify({ address: "t1", state: "live" }));
  put("exit-ls", "1");
  put("err-ls", "  connection refused\n");
  assert.deepEqual(await hostTerminals(["t1"], 10000), { ok: false, reason: "connection refused" });
  put("err-ls", "");
  put("exit-ls", "2");
  assert.deepEqual(await hostTerminals(["t1"], 10000), { ok: false, reason: "終了コード 2" });
  unlinkSync(join(fake, "exit-ls"));
  unlinkSync(join(fake, "err-ls"));
  // hc get の 3 でない失敗
  put("exit-get", "1");
  put("err-get", "connection reset\n");
  assert.deepEqual(await hostTerminals(["t1"], 10000), { ok: false, reason: "connection reset" });
});

test("hostTerminals はうまくいったとき、hc の stderr をどこにも出さない", () => {
  put("out-ls", JSON.stringify({ terminals: [] }));
  put("err-ls", "warning: 古い設定\n");
  const path = fileURLToPath(new URL("../src/herdr/host.ts", import.meta.url));
  // hc の stderr を受け継ぐと子の stderr に出るので、子のプロセスで呼んで子の stderr を見る
  writeFileSync(
    join(fake, "terminals.ts"),
    `import host from ${JSON.stringify(path)};\nprocess.stdout.write(JSON.stringify(await host.hostTerminals(["t1"], 10000)));\n`,
  );
  const child = spawnSync(process.execPath, [join(fake, "terminals.ts")], { encoding: "utf8" });
  assert.equal(child.stderr, "");
  assert.deepEqual(JSON.parse(child.stdout), { ok: true, terminals: [] });
});

test("hostTerminals は時間切れになったら、固まった hc をその子までまとめて止めて失敗を返す", async () => {
  put("hang-ls", "");
  const started = Date.now();
  assert.deepEqual(await hostTerminals(["t1"], 500), { ok: false, reason: "0.5 秒待っても応答がありませんでした" });
  assert.ok(Date.now() - started < 5000, "hc が終わるまで待った");
  assert.equal(await gone(await hangingPid()), true, "固まった hc の子が残った");
});

test("hostSelf は HC_TERMINAL_ID を返し、無ければ null", () => {
  process.env.HC_TERMINAL_ID = "t7";
  assert.equal(hostSelf(), "t7");
  delete process.env.HC_TERMINAL_ID;
  assert.equal(hostSelf(), null);
});

// 中核は登録の順に detect を聞いて host を選ぶ。hc のコマンドは起動しない（hc の無いマシンでも聞かれる）
test("detect は HC_TERMINAL_ID が空でなければ true、無い・空なら false で、hc を呼ばない", () => {
  process.env.HC_TERMINAL_ID = "t7";
  assert.equal(host.detect(), true);
  process.env.HC_TERMINAL_ID = "";
  assert.equal(host.detect(), false);
  delete process.env.HC_TERMINAL_ID;
  assert.equal(host.detect(), false);
  assert.deepEqual(calls(), []);
});

// hc send は送り手の HC_TERMINAL_ID があると本文を <hc from> で包む。送り手の印は中核が包むので、hc send には渡さない。
// hc run には渡す（外すと hc が親を記録せず、終了・許可待ちの知らせが coordinator に届かなくなる）
test("hostSend は HC_TERMINAL_ID を hc send の子にだけ渡さず、process.env と hostRunChild・hostLaunch の hc run には残す", () => {
  process.env.HC_TERMINAL_ID = "t7";
  put("out-run", '{"address":"t5"}\n');
  hostSend("t1", "a");
  hostSend("t1", "b", 30);
  hostRunChild("/work", ["watch", "p"]);
  hostLaunch("/work", "s-1", ["claude"]);
  assert.equal(process.env.HC_TERMINAL_ID, "t7");
  assert.deepEqual(readFileSync(join(fake, "env"), "utf8").split("\n").filter(Boolean), ["unset", "unset", "t7", "t7"]);
  // 本文は包まずにそのまま渡す
  assert.deepEqual(calls().slice(0, 2), [["send", "t1", "a"], ["send", "--wait", "--timeout", "30", "t1", "b"]]);
});

test("hostName・hostStopCommand・hostFindCommand は hc の名前と、hc で止める・探すコマンドを返す", () => {
  assert.equal(hostName(), "hc");
  assert.equal(hostStopCommand("t5"), "hc kill t5");
  assert.equal(hostFindCommand("s-1"), `hc ls --label ${HOST_SESSION_LABEL}=s-1`);
  assert.equal(hostFindCommand("s-1"), "hc ls --label thread.session=s-1");
});

// hc send・hc keys が人の打鍵の途切れを待つので、中核の送る関数は書きかけが置かれたままのときだけ待つ（いまの送り方を変えない）
test("sendWaitsForTyping は true", () => {
  assert.equal(host.sendWaitsForTyping, true);
});

// hc が thread の終了と許可待ちを coordinator に知らせるので、見張りの監視の部品は知らせない（二重にしない）
test("notifiesParent は true", () => {
  assert.equal(host.notifiesParent, true);
});

// 偽の herdr-app。呼ばれた引数をタブ区切りの 1 行で herdr-log に足し、ls には herdr-ls の中身を、do pane.split には新しい pane を返す。
// herdr-exit-<サブコマンドの 2 つ目>（pane.split・tab.new など）があれば、その中身の終了コードで終わる
const FAKE_HERDR_APP = `#!/bin/bash
for a in "$@"; do printf '%s\\t' "$a"; done >> "$FAKE_HC/herdr-log"
echo >> "$FAKE_HC/herdr-log"
if [[ -f "$FAKE_HC/herdr-exit-$2" ]]; then exit "$(cat "$FAKE_HC/herdr-exit-$2")"; fi
if [[ "$1" == ls ]]; then cat "$FAKE_HC/herdr-ls"; fi
if [[ "$2" == pane.split ]]; then echo '{"pane":"p9"}'; fi
exit 0
`;

// 偽の herdr-app を PATH に置いた子のプロセスで、host.ts の関数を 1 つ呼ぶ。返り値と、子の stderr と、herdr-app が呼ばれた引数を返す
function openInChild(call: string, herdrSession: string | undefined): { result: unknown; stderr: string; herdr: string[][] } {
  writeFileSync(join(fake, "herdr-app"), FAKE_HERDR_APP);
  chmodSync(join(fake, "herdr-app"), 0o755);
  const path = fileURLToPath(new URL("../src/herdr/host.ts", import.meta.url));
  writeFileSync(
    join(fake, "open.ts"),
    `import { writeFileSync } from "node:fs";\nimport host from ${JSON.stringify(path)};\nconst { hostOpenList, hostOpenOverview } = host;\n` +
      `writeFileSync(${JSON.stringify(join(fake, "result"))}, JSON.stringify(${call}));\n`,
  );
  // run.sh から流すと herdr-app が export された bash の関数（BASH_FUNC_herdr-app%%）で、PATH の偽物より先に使われるので外す
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("BASH_FUNC_")));
  if (herdrSession === undefined) delete env.HERDR_SESSION;
  else env.HERDR_SESSION = herdrSession;
  const child = spawnSync(process.execPath, [join(fake, "open.ts")], { encoding: "utf8", env });
  const herdr = existsSync(join(fake, "herdr-log"))
    ? readFileSync(join(fake, "herdr-log"), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.replace(/\t$/, "").split("\t"))
    : [];
  return { result: JSON.parse(readFileSync(join(fake, "result"), "utf8")), stderr: child.stderr, herdr };
}

test("hostOpenList は Herdr アプリの terminal の中なら herdr-mod の open-list で coordinator の右に一覧を開き、開いた pane を返す", () => {
  put("herdr-ls", JSON.stringify({ spaces: [{ tabs: [{ terminals: [{ terminal: "t100", pane: "p1" }] }] }] }));
  const opened = openInChild('hostOpenList("/proj", "t100", "pOLD")', "s1");
  assert.equal(opened.result, "p9");
  assert.deepEqual(
    opened.herdr.map((c) => c.slice(0, 2)),
    [["do", "pane.close"], ["ls"], ["do", "pane.split"], ["do", "pane.focus"]],
  );
  assert.deepEqual(opened.herdr[0], ["do", "pane.close", "--pane", "pOLD"]);
  assert.ok(opened.herdr[2].includes("p1"), `coordinator の pane を割っていない: ${opened.herdr[2]}`);
});

test("hostOpenList は Herdr アプリの terminal の外（HERDR_SESSION が無い・空）なら herdr-app を呼ばず、理由を出して null", () => {
  for (const session of [undefined, ""]) {
    const opened = openInChild('hostOpenList("/proj", "t100", "")', session);
    assert.equal(opened.result, null);
    assert.equal(opened.stderr, "Herdr アプリの terminal の外なので、thread の一覧は開きません\n");
    assert.deepEqual(opened.herdr, []);
  }
});

test("hostOpenList は open-list が開けなかったら null（理由は open-list が出す）", () => {
  put("herdr-ls", JSON.stringify({ spaces: [] }));
  const opened = openInChild('hostOpenList("/proj", "t100", "")', "s1");
  assert.equal(opened.result, null);
  assert.match(opened.stderr, /pane が herdr-app ls に見つからない/);
});

test("hostOpenOverview は Herdr アプリの terminal の中なら herdr-mod の open-overview で進み具合のタブを開き、その終了コードを返す", () => {
  put("herdr-ls", JSON.stringify({ spaces: [] }));
  const opened = openInChild('hostOpenOverview("/proj", "demo")', "s1");
  assert.equal(opened.result, 0);
  assert.deepEqual(opened.herdr.map((c) => c.slice(0, 4)), [["ls"], ["do", "tab.new", "--name", "進み具合 · demo"]]);
  put("herdr-exit-tab.new", "7");
  assert.equal(openInChild('hostOpenOverview("/proj", "demo")', "s1").result, 7);
});

test("hostOpenOverview は Herdr アプリの terminal の外なら herdr-app を呼ばず、理由と取り直した結果の場所を出して 0", () => {
  const opened = openInChild('hostOpenOverview("/proj", "demo")', undefined);
  assert.equal(opened.result, 0);
  assert.equal(opened.stderr, "Herdr アプリの terminal の外なので、進み具合のタブは開きません（取り直した結果は /proj/umbrella/status.json）\n");
  assert.deepEqual(opened.herdr, []);
});

test("hostEvents は一覧が変わるたびに渡し、hc が 0 で終わっても失敗の終了コードで終え、hc の stderr を出して最後の行を理由にする", async () => {
  const hcEvent = (terminal: string, type: string, data: unknown) => JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type, terminal, data } });
  put(
    "out-events",
    [
      JSON.stringify({ terminals: [
        { address: "t901", state: "live", status: { app: "claude-code", state: "working" }, cwd: "/somewhere" },
        { address: "t902", state: "finished", status: null, cwd: "/x" },
      ] }),
      hcEvent("t901", "status", { status: { app: "claude-code", state: "idle" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "heartbeat", params: { seq: 2 } }),
      // 一覧に出さない種類の差分
      hcEvent("t901", "title", { title: "x" }),
      hcEvent("t903", "created", { cwd: "/y", state: "live", status: null }),
      // 前と同じ結果になる差分
      hcEvent("t901", "status", { status: { app: "claude-code", state: "idle" } }),
    ].join("\n"),
  );
  put("err-events", "reconnecting\nconnection reset\n");
  const seen: unknown[] = [];
  let done: { code: number; reason: string } | undefined;
  const written = await stderrOf(async () => {
    done = await hostEvents((terminals) => seen.push(terminals)).done;
  });
  assert.deepEqual(done, { code: 1, reason: "connection reset" });
  assert.equal(written, "reconnecting\nconnection reset\n");
  const t901 = (status: string) => ({ address: "t901", state: "live", status, cwd: "/somewhere" });
  const t902 = { address: "t902", state: "finished", status: null, cwd: "/x" };
  assert.deepEqual(seen, [
    [t901("working"), t902],
    [t901("idle"), t902],
    [t901("idle"), t902, { address: "t903", state: "live", status: null, cwd: "/y" }],
  ]);
  put("exit-events", "4");
  unlinkSync(join(fake, "err-events"));
  assert.deepEqual(await hostEvents(() => {}).done, { code: 4, reason: "hc events failed" });
});

test("hostEvents の stop は、流し続ける hc をその子までまとめて止める", async () => {
  put("hang-events", "");
  const events = hostEvents(() => {});
  const pid = await hangingPid();
  events.stop();
  assert.equal((await events.done).code, 1);
  assert.equal(await gone(pid), true, "hc の子が残った");
});

// pj ls は、この reject も host から読めなかった・受けられなくなった失敗として 1 行の理由にする（pj-ls.ts の listOnce・listForever）
test("hc を起動できなければ、hostTerminals と hostEvents の done は失敗を返さずに reject する", async () => {
  process.env.PATH = mkdtempSync(join(tmpdir(), "no-hc-"));
  await assert.rejects(hostTerminals(["t1"], 5000), { code: "ENOENT" });
  await assert.rejects(hostEvents(() => {}).done, { code: "ENOENT" });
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

test("hcEventsReader は一覧が前と変わったときだけ一覧を返し、JSON でない行は飛ばす", () => {
  const read = hcEventsReader();
  assert.deepEqual(read(JSON.stringify({ terminals: [term("t1", "/a")] })), [{ address: "t1", state: "live", status: null, cwd: "/a" }]);
  // 一覧に出る値が変わらない写しと heartbeat では返さない
  assert.equal(read(JSON.stringify({ terminals: [term("t1", "/a", { labels: { x: "1" } })] })), null);
  assert.equal(read(JSON.stringify({ method: "heartbeat" })), null);
  assert.equal(read("{書きかけ"), null);
  assert.deepEqual(read(JSON.stringify(event("lost", "t1"))), [{ address: "t1", state: "lost", status: null, cwd: "/a" }]);
});
