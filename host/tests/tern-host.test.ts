// host の Tern 版（src/tern/host.ts）。偽の tern を TERN_EXE で渡し、約束の各操作が tern をどう呼び、出力をどう読み替えるかを
// 確かめる。bin のコマンドを通した host の選び方は tests/run.sh の open・start のテストで確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostDriver } from "../../core/src/lib/host.ts";
import host from "../src/tern/host.ts";

const {
  HOST_SESSION_LABEL,
  detect,
  hostFindCommand,
  hostGet,
  hostKeys,
  hostName,
  hostScreen,
  hostSelf,
  hostSend,
  hostStatus,
  hostStopCommand,
  hostWait,
} = host;

// 偽の tern。呼ばれた引数をタブ区切りの 1 行で log に足す。応答は $FAKE_TERN の下のファイルで決める。<コマンド> は最初の引数
// （agents wait だけは agents-wait、send は send-<text か keys>）:
//   out-<コマンド>   そのコマンドの stdout
//   exit-<コマンド>  あれば、理由を stderr に出して、その中身の終了コードで終わる
//   hold-events     あれば、events は out-events を出した後も終わらずに流し続ける（本物の tern events は止めるまで終わらない）
const FAKE_TERN = `#!/bin/bash
for a in "$@"; do printf '%s\\t' "$a"; done >> "$FAKE_TERN/log"
echo >> "$FAKE_TERN/log"
cmd="$1"
if [[ "$1" == agents && "\${2-}" == wait ]]; then cmd=agents-wait; fi
if [[ "$1" == send ]]; then cmd="send-\${3-}"; fi
if [[ -f "$FAKE_TERN/out-$cmd" ]]; then cat "$FAKE_TERN/out-$cmd"; fi
if [[ -f "$FAKE_TERN/exit-$cmd" ]]; then echo "tern $cmd failed" >&2; exit "$(cat "$FAKE_TERN/exit-$cmd")"; fi
if [[ "$cmd" == events && -f "$FAKE_TERN/hold-events" ]]; then exec sleep 30; fi
exit 0
`;

let fake = "";
const saved = { PATH: process.env.PATH, FAKE_TERN: process.env.FAKE_TERN, TERN_EXE: process.env.TERN_EXE, TERN_PANE: process.env.TERN_PANE };

beforeEach(() => {
  fake = mkdtempSync(join(tmpdir(), "tern-host-"));
  writeFileSync(join(fake, "tern"), FAKE_TERN);
  chmodSync(join(fake, "tern"), 0o755);
  writeFileSync(join(fake, "log"), "");
  process.env.FAKE_TERN = fake;
  process.env.TERN_EXE = join(fake, "tern");
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function calls(): string[][] {
  return readFileSync(join(fake, "log"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replace(/\t$/, "").split("\t"));
}

const put = (name: string, text: string) => writeFileSync(join(fake, name), text);

// fn の間に console.error に渡されたもの
function errorsOf(fn: () => unknown): string {
  const error = console.error;
  let written = "";
  console.error = (...args: unknown[]) => {
    written += `${args.join(" ")}\n`;
  };
  try {
    fn();
  } finally {
    console.error = error;
  }
  return written;
}

// tern ls --json の形（#15 で実機の Tern 1.0.4 で確かめた欄のうち、読むものと、読まずに並ぶもの）。タブのブロックと、退避中（park）の
// ブロックは別の配列に入る
function putLs(blocks: object[], parked: object[] = []): void {
  put(
    "out-ls",
    `${JSON.stringify({
      sessions: [{ id: 1, name: "work", shown: true, tabs: [{ id: 2, name: "tab", blocks }], parked }],
      detached: [],
    })}\n`,
  );
}

// tern agents --json は最上位が項目の配列（Tern 1.0.4 の実機で確かめた）
function putAgents(agents: object[]): void {
  put("out-agents", `${JSON.stringify(agents)}\n`);
}

const liveBlock = (id: number, cwd = "/work") => ({ id, title: "claude", cwd, program: "env", args: [], exited: null, live: true, keep_open: false });

function putProcess(argv: string[]): void {
  put("out-process", `${JSON.stringify({ pane: 7, child: 100, group: 100, foreground: { pid: 101, name: "claude", argv, cwd: "/work" } })}\n`);
}

test("hostGet はタブのブロックの ls・agents・process を合わせ、hc get の形（state・cwd・status.state・foreground.argv）で返す", () => {
  putLs([liveBlock(3, "/other"), liveBlock(7)]);
  putAgents([{ kind: "agent", program: "claude", pane: 7, state: "working" }]);
  putProcess(["claude", "--model", "opus"]);
  const got = hostGet("7");
  assert.equal(got.ok, true);
  assert.deepEqual(JSON.parse((got as { json: string }).json), {
    address: "7",
    state: "live",
    cwd: "/work",
    status: { state: "working" },
    foreground: { argv: ["claude", "--model", "opus"] },
  });
  assert.deepEqual(calls(), [["ls", "--json"], ["agents", "--json"], ["process", "7", "--json"]]);
});

test("hostGet は退避中（セッションの parked）のブロックも読む", () => {
  putLs([liveBlock(3)], [liveBlock(9, "/parked")]);
  putAgents([{ kind: "agent", program: "claude", pane: 9, state: "idle", parked: true }]);
  putProcess(["claude"]);
  const got = hostGet("9");
  assert.deepEqual(JSON.parse((got as { json: string }).json), {
    address: "9",
    state: "live",
    cwd: "/parked",
    status: { state: "idle" },
    foreground: { argv: ["claude"] },
  });
});

// 中核の使い手（state.js・watch.ts・message.ts など）は hc の状態の文字列で比べる
for (const [tern, expected] of [
  ["working", "working"],
  ["waiting_input", "blocked"],
  ["idle", "idle"],
] as const) {
  test(`agents の ${tern} は hostGet の status.state と hostStatus で ${expected} になる`, () => {
    putLs([liveBlock(7)]);
    putAgents([{ pane: 7, state: tern }]);
    putProcess(["claude"]);
    assert.equal(JSON.parse((hostGet("7") as { json: string }).json).status.state, expected);
    assert.deepEqual(hostStatus("7"), { ok: true, status: expected });
  });
}

test("agents の exited は終わった terminal（state が finished、status と foreground が null）で、process を読まない", () => {
  putLs([liveBlock(7)]);
  putAgents([{ pane: 7, state: "exited" }]);
  assert.deepEqual(JSON.parse((hostGet("7") as { json: string }).json), {
    address: "7",
    state: "finished",
    cwd: "/work",
    status: null,
    foreground: null,
  });
  assert.deepEqual(hostStatus("7"), { ok: true, status: "" });
  assert.equal(
    calls().some((c) => c[0] === "process"),
    false,
  );
});

// シェルの中で起動した Claude Code（pj open の coordinator）は agents に出ない。前面の argv は process から読める
test("agents に項目の無いブロックは hostGet の status が null で、前面は process から読む。events にも行が無ければ hostStatus は空", () => {
  putLs([liveBlock(7)]);
  putAgents([{ pane: 3, state: "working" }]);
  putProcess(["claude", "--append-system-prompt-file", "/p/coordinator-prompt.md"]);
  const view = JSON.parse((hostGet("7") as { json: string }).json);
  assert.equal(view.status, null);
  assert.deepEqual(view.foreground, { argv: ["claude", "--append-system-prompt-file", "/p/coordinator-prompt.md"] });
  assert.deepEqual(hostStatus("7"), { ok: true, status: "" });
});

test("live でないブロックは state が finished で、process を読まない", () => {
  putLs([{ ...liveBlock(7), live: false, exited: 0 }]);
  putAgents([]);
  assert.deepEqual(JSON.parse((hostGet("7") as { json: string }).json), {
    address: "7",
    state: "finished",
    cwd: "/work",
    status: null,
    foreground: null,
  });
  assert.deepEqual(calls(), [["ls", "--json"], ["agents", "--json"]]);
});

test("ls に無いブロックは終了コード 3 で、ignore なら理由を出さない", () => {
  putLs([liveBlock(3)]);
  putAgents([]);
  let got: unknown;
  assert.equal(
    errorsOf(() => {
      got = hostGet("7");
    }),
    "Tern に 7 のブロックがありません\n",
  );
  assert.deepEqual(got, { ok: false, code: 3 });
  assert.equal(
    errorsOf(() => {
      got = hostGet("7", "ignore");
    }),
    "",
  );
  assert.deepEqual(got, { ok: false, code: 3 });
  // hostStatus は ls を読まないので、無いブロックも agents・events に行が無いブロックと同じく空（呼び出し元は 3 を見分けていない）
  assert.deepEqual(hostStatus("7"), { ok: true, status: "" });
});

test("ls・agents・process が失敗したら、その終了コードの失敗を返す", () => {
  putLs([liveBlock(7)]);
  putAgents([{ pane: 7, state: "working" }]);
  putProcess(["claude"]);
  put("exit-process", "4");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 4 });
  put("exit-agents", "5");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 5 });
  assert.deepEqual(hostStatus("7"), { ok: false, code: 5 });
  put("exit-ls", "6");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 6 });
});

test("JSON でない・形の違う tern の出力は、理由を出して終了コード 2 の失敗にする", () => {
  put("out-ls", "not json\n");
  let got: unknown;
  assert.match(
    errorsOf(() => {
      got = hostGet("7");
    }),
    /^tern ls --json の出力を JSON として読めません: not json/,
  );
  assert.deepEqual(got, { ok: false, code: 2 });
  put("out-ls", '{"windows":[]}\n');
  assert.match(
    errorsOf(() => {
      got = hostGet("7");
    }),
    /^tern ls --json の出力に sessions の配列がありません/,
  );
  assert.deepEqual(got, { ok: false, code: 2 });
  putLs([liveBlock(7)]);
  put("out-agents", '{"agents":[]}\n');
  assert.match(
    errorsOf(() => {
      got = hostGet("7");
    }),
    /^tern agents --json の出力が配列ではありません/,
  );
  assert.deepEqual(got, { ok: false, code: 2 });
  putAgents([]);
  put("out-process", "oops\n");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 2 });
  put("out-process", "null\n");
  assert.match(
    errorsOf(() => {
      got = hostGet("7");
    }),
    /^tern process 7 --json の出力を JSON のオブジェクトとして読めません: null/,
  );
  assert.deepEqual(got, { ok: false, code: 2 });
});

test("hostScreen は tern capture の stdout を返し、失敗したらその終了コード", () => {
  put("out-capture", "画面\n2 行目\n");
  assert.deepEqual(hostScreen("7"), { ok: true, screen: "画面\n2 行目\n" });
  assert.deepEqual(calls(), [["capture", "7"]]);
  put("exit-capture", "1");
  assert.deepEqual(hostScreen("8"), { ok: false, code: 1 });
});

test("hostWait は idle か waiting_input まで待たせ、時間切れの 124 をそのまま返す", () => {
  put("out-agents-wait", "idle\n最後のメッセージ\n");
  assert.deepEqual(hostWait("7", 30), { ok: true });
  assert.deepEqual(calls(), [["agents", "wait", "7", "--until", "idle,waiting_input", "--timeout", "30"]]);
  put("exit-agents-wait", "124");
  assert.deepEqual(hostWait("7", 5), { ok: false, code: 124 });
});

// 送り手の印は中核が包む（sender-mark.ts）。host は本文に手を加えない
test("hostSend は本文を包まずにそのまま text で入れてから Enter を押し、wait を渡すとターンが終わるまで待つ", () => {
  const text = '<hc from="t1">本文 $HOME `x` \'q\'</hc>';
  assert.deepEqual(hostSend("7", text), { ok: true });
  assert.deepEqual(calls(), [
    ["send", "7", "text", text],
    ["send", "7", "keys", "Enter"],
  ]);
  writeFileSync(join(fake, "log"), "");
  assert.deepEqual(hostSend("7", "本文", 30), { ok: true });
  assert.deepEqual(calls(), [
    ["send", "7", "text", "本文"],
    ["send", "7", "keys", "Enter"],
    ["agents", "wait", "7", "--until", "idle,waiting_input", "--timeout", "30"],
  ]);
});

test("hostSend は本文を入れられなければ Enter を押さずに、その終了コードの失敗を返す。Enter・待ちの失敗もその終了コード", () => {
  put("exit-send-text", "4");
  assert.deepEqual(hostSend("7", "本文", 30), { ok: false, code: 4 });
  assert.deepEqual(calls(), [["send", "7", "text", "本文"]]);
  rmSync(join(fake, "exit-send-text"));
  put("exit-send-keys", "5");
  assert.deepEqual(hostSend("7", "本文", 30), { ok: false, code: 5 });
  rmSync(join(fake, "exit-send-keys"));
  put("exit-agents-wait", "124");
  assert.deepEqual(hostSend("7", "本文", 30), { ok: false, code: 124 });
});

test("hostKeys は tern send keys でキーをそのまま押し、失敗したらその終了コード", () => {
  assert.deepEqual(hostKeys("7", "ctrl+s"), { ok: true });
  assert.deepEqual(calls(), [["send", "7", "keys", "ctrl+s"]]);
  put("exit-send-keys", "3");
  assert.deepEqual(hostKeys("7", "ctrl+s"), { ok: false, code: 3 });
});

// tern send は人の打鍵を待たないので、中核の送る関数が入力欄の変化を見て待つ
test("sendWaitsForTyping は false", () => {
  assert.equal(host.sendWaitsForTyping, false);
});

test("hostStatus は tern agents --json の 1 回で読み、waiting_input を blocked にする（退避中のブロックも）", () => {
  putAgents([
    { pane: 3, state: "working" },
    { pane: 7, state: "waiting_input", parked: true },
  ]);
  assert.deepEqual(hostStatus("7"), { ok: true, status: "blocked" });
  assert.deepEqual(calls(), [["agents", "--json"]]);
});

// pj open がシェルの中で起動する coordinator は agents に出ないが、tern events の購読の時点の行には出る
test("agents に出ないブロックは、tern events の購読の時点のそのブロックの行で読み、行が来たら上限まで待たずに購読を止める", () => {
  putAgents([{ pane: 3, state: "working" }]);
  put(
    "out-events",
    ['{"event":"status_changed","pane":3,"state":"working"}', '{"event":"status_changed","pane":7,"state":"waiting_input"}', ""].join("\n"),
  );
  put("hold-events", "");
  const started = Date.now();
  assert.deepEqual(hostStatus("7"), { ok: true, status: "blocked" });
  assert.ok(Date.now() - started < 1500, `上限（2 秒）まで待った: ${Date.now() - started}ms`);
  assert.deepEqual(calls(), [
    ["agents", "--json"],
    ["events", "--filter", "status_changed"],
  ]);
  for (const [state, expected] of [
    ["idle", "idle"],
    ["working", "working"],
  ]) {
    put("out-events", `{"event":"status_changed","pane":7,"state":"${state}","outcome":"done"}\n`);
    assert.deepEqual(hostStatus("7"), { ok: true, status: expected }, state);
  }
});

test("tern events にそのブロックの行が来なければ、上限で読みやめて空を返す。events が失敗したらその終了コード", () => {
  putAgents([]);
  put("out-events", 'not json\n{"event":"status_changed","pane":3,"state":"working"}\n');
  put("hold-events", "");
  const started = Date.now();
  assert.deepEqual(hostStatus("7"), { ok: true, status: "" });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 2000 && elapsed < 6000, `上限の 2 秒で読みやめていない: ${elapsed}ms`);
  rmSync(join(fake, "hold-events"));
  put("exit-events", "7");
  assert.deepEqual(hostStatus("7"), { ok: false, code: 7 });
});

test("hostSelf は TERN_PANE を返し、無い・空なら理由を出して null", () => {
  process.env.TERN_PANE = "7";
  assert.equal(hostSelf(), "7");
  process.env.TERN_PANE = "";
  let self: unknown = "";
  assert.equal(
    errorsOf(() => {
      self = hostSelf();
    }),
    "Tern の pane の中で実行してください（TERN_PANE がありません）\n",
  );
  assert.equal(self, null);
  delete process.env.TERN_PANE;
  assert.equal(
    errorsOf(() => hostSelf()),
    "Tern の pane の中で実行してください（TERN_PANE がありません）\n",
  );
});

test("detect は TERN_PANE が空でなければ true、無い・空なら false で、tern を呼ばない", () => {
  process.env.TERN_PANE = "7";
  assert.equal(detect(), true);
  process.env.TERN_PANE = "";
  assert.equal(detect(), false);
  delete process.env.TERN_PANE;
  assert.equal(detect(), false);
  assert.deepEqual(calls(), []);
});

test("TERN_EXE が空なら PATH の tern を起動する", () => {
  process.env.TERN_EXE = "";
  process.env.PATH = `${fake}:${saved.PATH}`;
  put("out-capture", "PATH の tern\n");
  assert.deepEqual(hostScreen("7"), { ok: true, screen: "PATH の tern\n" });
  assert.deepEqual(calls(), [["capture", "7"]]);
});

test("tern を起動できなければ投げる", () => {
  process.env.TERN_EXE = join(fake, "missing-tern");
  assert.throws(() => hostScreen("7"), /ENOENT/);
});

test("まだ作っていない操作は、関数の名前と理由つきで投げる（hostTerminals は reject）", async () => {
  const notYet = (name: string) => ({ message: `Tern の host では ${name} をまだ作っていません（#15 の子の issue で足します）` });
  // 中核は約束の型（HostDriver）の引数で呼ぶ
  const driver: HostDriver = host;
  assert.throws(() => driver.hostLaunch("/w", "s", ["claude"]), notYet("hostLaunch"));
  assert.throws(() => driver.hostFind("s"), notYet("hostFind"));
  assert.throws(() => driver.hostRunChild("/w", ["watch"]), notYet("hostRunChild"));
  assert.throws(() => driver.hostEvents(() => {}), notYet("hostEvents"));
  assert.throws(() => driver.hostAttach("7"), notYet("hostAttach"));
  assert.throws(() => driver.hostKill("7"), notYet("hostKill"));
  assert.throws(() => driver.hostKillQuietly("7", "3"), notYet("hostKillQuietly"));
  assert.throws(() => driver.hostRemoveCaptured("7"), notYet("hostRemoveCaptured"));
  assert.throws(() => driver.hostShowReport("7"), notYet("hostShowReport"));
  await assert.rejects(driver.hostTerminals(["7"], 1000), notYet("hostTerminals"));
  // 任意の操作は持たない（中核が理由を出す）
  assert.equal("hostOpenList" in host, false);
  assert.equal("hostOpenOverview" in host, false);
  assert.deepEqual(calls(), []);
});

test("hostName・hostStopCommand・hostFindCommand は Tern の名前と、Tern で止める・探すコマンドを返す", () => {
  assert.equal(hostName(), "tern");
  assert.equal(HOST_SESSION_LABEL, "thread.session");
  assert.equal(hostStopCommand("7"), "tern close 7");
  assert.equal(hostFindCommand("s-1"), "tern ls --json | grep -F 'thread.session=s-1'");
});
