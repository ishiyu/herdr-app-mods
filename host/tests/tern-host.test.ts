// host の Tern 版（src/tern/host.ts）。偽の tern を TERN_EXE で渡し、約束の各操作が tern をどう呼び、出力をどう読み替えるかを
// 確かめる。bin のコマンドを通した host の選び方は tests/run.sh の open・start・pj ls のテストで確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { HostDriver, ListTerminal } from "../../core/src/lib/host.ts";
import host, { applyTernEvent, applyTernLs, emptyTernTable, type TernTable, ternEventsReader, terminalsOfTable } from "../src/tern/host.ts";

const {
  HOST_SESSION_LABEL,
  detect,
  hostEvents,
  hostFindCommand,
  hostGet,
  hostName,
  hostScreen,
  hostSelf,
  hostShowReport,
  hostStatus,
  hostStopCommand,
  hostTerminals,
  hostWait,
} = host;

// 偽の tern。呼ばれた引数をタブ区切りの 1 行で log に足す（ls と agents が並んで呼ばれても行が混ざらないよう、1 回で書く）。
// 応答は $FAKE_TERN の下のファイルで決める。<コマンド> は最初の引数（agents wait だけは agents-wait）:
//   hang-<コマンド>  あれば、子（/bin/sh）を起こして 60 秒待つ（tern が固まった形）。子の番号を hang-pid に書く
//   after-hang-<コマンド>  あれば、ほかのコマンドの hang の子が hang-pid を書くまで待ってから応答する
//   gate-<コマンド>  あれば、テストがそのファイルを消すまで待ってから応答する
//   out-<コマンド>   そのコマンドの stdout
//   exit-<コマンド>  あれば、理由を stderr に出して、その中身の終了コードで終わる
// events は exit-events が無ければ、$FAKE_TERN/events を頭から流し続ける（テストが行を足す）
const FAKE_TERN = `#!/bin/bash
line=""
for a in "$@"; do line+="$a"$'\\t'; done
printf '%s\\n' "$line" >> "$FAKE_TERN/log"
cmd="$1"
if [[ "$1" == agents && "\${2-}" == wait ]]; then cmd=agents-wait; fi
if [[ -f "$FAKE_TERN/after-hang-$cmd" ]]; then while [[ ! -s "$FAKE_TERN/hang-pid" ]]; do /bin/sleep 0.05; done; fi
while [[ -f "$FAKE_TERN/gate-$cmd" ]]; do /bin/sleep 0.05; done
if [[ -f "$FAKE_TERN/hang-$cmd" ]]; then /bin/sh -c 'echo $$ > "$1"; exec /bin/sleep 60' sh "$FAKE_TERN/hang-pid"; fi
if [[ -f "$FAKE_TERN/out-$cmd" ]]; then cat "$FAKE_TERN/out-$cmd"; fi
if [[ -f "$FAKE_TERN/exit-$cmd" ]]; then echo "tern $cmd failed" >&2; exit "$(cat "$FAKE_TERN/exit-$cmd")"; fi
if [[ "$cmd" == events ]]; then exec tail -n +1 -f "$FAKE_TERN/events"; fi
exit 0
`;

let fake = "";
const saved = { PATH: process.env.PATH, FAKE_TERN: process.env.FAKE_TERN, TERN_EXE: process.env.TERN_EXE, TERN_PANE: process.env.TERN_PANE };

beforeEach(() => {
  fake = mkdtempSync(join(tmpdir(), "tern-host-"));
  writeFileSync(join(fake, "tern"), FAKE_TERN);
  chmodSync(join(fake, "tern"), 0o755);
  writeFileSync(join(fake, "log"), "");
  writeFileSync(join(fake, "events"), "");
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

// ok が true になるまで待つ（上限 10 秒）
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await sleep(50);
  }
  throw new Error(`${what} にならない`);
}

// 偽の tern が hang-<コマンド> で起こした子の番号。書かれるまで待つ
async function hangingPid(): Promise<number> {
  let pid = 0;
  await until("偽の tern が子を起こす", () => {
    if (existsSync(join(fake, "hang-pid"))) pid = Number(readFileSync(join(fake, "hang-pid"), "utf8").trim());
    return pid > 0;
  });
  return pid;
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

// 偽の tern events が流す行を足す
const ternEvent = (event: object) => appendFileSync(join(fake, "events"), `${JSON.stringify(event)}\n`);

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
test("agents に項目の無いブロックは status が null・hostStatus が空で、前面は process から読む", () => {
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

// --keep-open で起動して終わったブロックは、ブロックが残るので live が true のまま、exited が終了コードになる
const keptOpenBlock = (id: number) => ({ ...liveBlock(id), live: true, exited: 3, keep_open: true });

test("--keep-open で終わったブロック（live が true・exited が 3）は state が finished で、process を読まない", () => {
  putLs([keptOpenBlock(7)]);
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
  assert.deepEqual(hostStatus("7"), { ok: false, code: 3 });
});

test("ls・agents・process が失敗したら、その終了コードの失敗を返す", () => {
  putLs([liveBlock(7)]);
  putAgents([{ pane: 7, state: "working" }]);
  putProcess(["claude"]);
  put("exit-process", "4");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 4 });
  put("exit-agents", "5");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 5 });
  put("exit-ls", "6");
  assert.deepEqual(hostGet("7", "ignore"), { ok: false, code: 6 });
  assert.deepEqual(hostStatus("7"), { ok: false, code: 6 });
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

test("まだ作っていない操作は、関数の名前と理由つきで投げる", () => {
  const notYet = (name: string) => ({ message: `Tern の host では ${name} をまだ作っていません（#15 の子の issue で足します）` });
  // 中核は約束の型（HostDriver）の引数で呼ぶ
  const driver: HostDriver = host;
  assert.throws(() => driver.hostKeys("7", "enter"), notYet("hostKeys"));
  assert.throws(() => driver.hostSend("7", "本文"), notYet("hostSend"));
  assert.throws(() => driver.hostLaunch("/w", "s", ["claude"]), notYet("hostLaunch"));
  assert.throws(() => driver.hostFind("s"), notYet("hostFind"));
  assert.throws(() => driver.hostRunChild("/w", ["watch"]), notYet("hostRunChild"));
  assert.throws(() => driver.hostAttach("7"), notYet("hostAttach"));
  assert.throws(() => driver.hostKill("7"), notYet("hostKill"));
  assert.throws(() => driver.hostKillQuietly("7", "3"), notYet("hostKillQuietly"));
  assert.throws(() => driver.hostRemoveCaptured("7"), notYet("hostRemoveCaptured"));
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

// --- hostTerminals

// 並んで呼ぶので、呼ばれた順は決まらない
const sortedCalls = () => calls().sort((a, b) => a.join(" ").localeCompare(b.join(" ")));

test("hostTerminals は渡した数によらず ls・agents を 1 回ずつ呼び、渡したブロックを終わったものも含めて一覧の形で返す", async () => {
  putLs([liveBlock(3), liveBlock(7, "/p/threads/t001"), keptOpenBlock(8)], [liveBlock(9, "/parked")]);
  putAgents([{ pane: 7, state: "waiting_input" }, { pane: 9, state: "exited" }, { pane: 3, state: "working" }]);
  assert.deepEqual(await hostTerminals(["7", "8", "9", "42"], 10000), {
    ok: true,
    terminals: [
      { address: "7", state: "live", status: "blocked", cwd: "/p/threads/t001" },
      { address: "8", state: "finished", status: null, cwd: "/work" },
      { address: "9", state: "finished", status: null, cwd: "/parked" },
    ],
  });
  assert.deepEqual(sortedCalls(), [["agents", "--json"], ["ls", "--json"]]);
  writeFileSync(join(fake, "log"), "");
  assert.deepEqual(await hostTerminals(["7"], 10000), { ok: true, terminals: [{ address: "7", state: "live", status: "blocked", cwd: "/p/threads/t001" }] });
  assert.deepEqual(sortedCalls(), [["agents", "--json"], ["ls", "--json"]]);
  // 渡したブロックが無ければ tern を呼ばない
  writeFileSync(join(fake, "log"), "");
  assert.deepEqual(await hostTerminals([], 10000), { ok: true, terminals: [] });
  assert.deepEqual(calls(), []);
});

test("hostTerminals は tern が失敗したら、tern の stderr を理由に返す", async () => {
  putLs([liveBlock(7)]);
  putAgents([]);
  put("exit-agents", "5");
  assert.deepEqual(await hostTerminals(["7"], 10000), { ok: false, reason: "tern agents failed" });
  put("exit-ls", "6");
  assert.deepEqual(await hostTerminals(["7"], 10000), { ok: false, reason: "tern ls failed" });
});

test("hostTerminals は時間切れになったら、固まった tern をその子までまとめて止めて失敗を返す", async () => {
  putLs([liveBlock(7)]);
  putAgents([]);
  put("hang-ls", "");
  const started = Date.now();
  assert.deepEqual(await hostTerminals(["7"], 500), { ok: false, reason: "0.5 秒待っても応答がありませんでした" });
  assert.ok(Date.now() - started < 5000, "tern が終わるまで待った");
  assert.equal(await gone(await hangingPid()), true, "固まった tern の子が残った");
});

// 呼び出し側（thread-listing.ts）は reject も host から読めなかった失敗として扱う
test("hostTerminals は tern の出力が JSON でない・形が違うと投げる", async () => {
  put("out-ls", "not json\n");
  putAgents([]);
  await assert.rejects(hostTerminals(["7"], 10000), /^Error: tern ls --json の出力を JSON として読めません: not json/);
  putLs([liveBlock(7)]);
  put("out-agents", '{"agents":[]}\n');
  await assert.rejects(hostTerminals(["7"], 10000), /tern agents --json の出力が配列ではありません/);
});

test("hostShowReport は tern を呼ばずに成功を返す", () => {
  const driver: HostDriver = host;
  assert.deepEqual(driver.hostShowReport("7", "done", "2026-12-01T00:00:00Z"), { ok: true });
  assert.deepEqual(hostShowReport(), { ok: true });
  assert.deepEqual(calls(), []);
});

// --- events の行の当て方

const statusChanged = (pane: number, state: string, outcome?: string) => ({ event: "status_changed", pane, state, ...(outcome ? { outcome } : {}) });

function applyAll(table: TernTable, events: object[]): TernTable {
  return events.reduce((t: TernTable, e) => applyTernEvent(t, e).table, table);
}

test("events の行を順に当てると、状態が working → blocked → idle → error と移り、pane_exited で終わり、pane_closed で消える", () => {
  let table = emptyTernTable();
  // 購読の直後の行は最初の ls の結果より先に届く。ls を当てるまでは一覧を出さない
  table = applyAll(table, [statusChanged(7, "working")]);
  assert.equal(terminalsOfTable(table), null);
  table = applyTernLs(table, [liveBlock(7, "/p/threads/t001"), liveBlock(8)]);
  const t7 = (status: string | null, state = "live") => ({ address: "7", state, status, cwd: "/p/threads/t001" });
  const t8 = { address: "8", state: "live", status: null, cwd: "/work" };
  assert.deepEqual(terminalsOfTable(table), [t7("working"), t8]);
  for (const [event, status] of [
    [statusChanged(7, "waiting_input"), "blocked"],
    [statusChanged(7, "idle", "done"), "idle"],
    [statusChanged(7, "working"), "working"],
    [statusChanged(7, "idle"), "idle"],
    [statusChanged(7, "idle", "error"), "error"],
    [statusChanged(7, "starting"), null],
    [statusChanged(7, "working"), "working"],
    // 眠った pane は Tern が最後の状態を残すことがあるので、状態を消す
    [{ event: "pane_hibernated", pane: 7 }, null],
  ] as const) {
    table = applyTernEvent(table, event).table;
    assert.deepEqual(terminalsOfTable(table)?.[0], t7(status), JSON.stringify(event));
  }
  table = applyAll(table, [statusChanged(7, "working"), { event: "pane_exited", pane: 7, status: 0 }]);
  assert.deepEqual(terminalsOfTable(table), [t7(null, "finished"), t8]);
  // 終わる前に読んだ ls の結果が後から届いても、動いているに戻さない
  table = applyTernLs(table, [liveBlock(7, "/p/threads/t001"), liveBlock(8)]);
  assert.deepEqual(terminalsOfTable(table), [t7(null, "finished"), t8]);
  table = applyTernEvent(table, { event: "pane_closed", pane: 7, by: 1 }).table;
  assert.deepEqual(terminalsOfTable(table), [t8]);
  // 閉じる前に読んだ ls の結果が後から届いても、ブロックを戻さない
  table = applyTernLs(table, [liveBlock(7, "/p/threads/t001"), liveBlock(8)]);
  assert.deepEqual(terminalsOfTable(table), [t8]);
});

test("ls の結果を当てると state と cwd を置き換え、状態は events から来たものを残す。--keep-open で終わったブロックは finished", () => {
  let table = applyTernLs(emptyTernTable(), [liveBlock(7, "/a"), keptOpenBlock(8)]);
  table = applyAll(table, [statusChanged(7, "working")]);
  table = applyTernLs(table, [{ ...liveBlock(7, "/b"), exited: 0 }, liveBlock(9)]);
  assert.deepEqual(terminalsOfTable(table), [
    { address: "7", state: "finished", status: "working", cwd: "/b" },
    { address: "9", state: "live", status: null, cwd: "/work" },
  ]);
  assert.deepEqual(terminalsOfTable(applyTernLs(emptyTernTable(), [keptOpenBlock(8)])), [{ address: "8", state: "finished", status: null, cwd: "/work" }]);
});

test("pane_spawned は表を変えずに ls の読み直しの印を返し、一覧を変えない種類と pane の無い行は表を変えない", () => {
  const table = applyTernLs(emptyTernTable(), [liveBlock(7)]);
  assert.deepEqual(applyTernEvent(table, { event: "pane_spawned", pane: 9, by: 369 }), { table, reread: true });
  for (const event of [
    { event: "client_connected", pane: 7 },
    { event: "client_left", pane: 7 },
    { event: "layout_changed", pane: 7 },
    { event: "title_changed", pane: 7, title: "x" },
    { event: "cwd_changed", pane: 7, cwd: "/private/tmp", followed: false },
    { event: "status_changed", state: "working" },
    null,
    3,
  ]) {
    assert.deepEqual(applyTernEvent(table, event), { table, reread: false }, JSON.stringify(event));
  }
});

test("ternEventsReader は最初の ls の結果の後から、一覧が前と変わったときだけ一覧を返し、JSON でない行は理由を出して飛ばす", () => {
  const read = ternEventsReader();
  assert.deepEqual(read.event(JSON.stringify(statusChanged(7, "working"))), { changed: null, reread: false });
  assert.deepEqual(read.listing([liveBlock(7)]), [{ address: "7", state: "live", status: "working", cwd: "/work" }]);
  // 同じ結果になる行と読み直し
  assert.deepEqual(read.event(JSON.stringify(statusChanged(7, "working"))), { changed: null, reread: false });
  assert.equal(read.listing([liveBlock(7)]), null);
  assert.deepEqual(read.event(JSON.stringify({ event: "pane_spawned", pane: 9 })), { changed: null, reread: true });
  let got: unknown;
  assert.equal(
    errorsOf(() => {
      got = read.event("{書きかけ");
    }),
    "tern events の行を JSON として読めません: {書きかけ\n",
  );
  assert.deepEqual(got, { changed: null, reread: false });
  assert.deepEqual(read.event(JSON.stringify(statusChanged(7, "waiting_input"))), {
    changed: [{ address: "7", state: "live", status: "blocked", cwd: "/work" }],
    reread: false,
  });
});

// --- hostEvents

const lastIs = (seen: ListTerminal[][], expected: ListTerminal[]) => JSON.stringify(seen.at(-1)) === JSON.stringify(expected);

test("hostEvents は events を受けてから ls を読み、行を当てた一覧を変わるたびに渡し、pane_spawned で ls を読み直す", async () => {
  putLs([liveBlock(7, "/p/threads/t001"), keptOpenBlock(8)]);
  ternEvent({ event: "client_connected", client: 1 });
  ternEvent(statusChanged(7, "working"));
  const seen: ListTerminal[][] = [];
  const events = hostEvents((terminals) => seen.push(terminals));
  const t7 = (status: string | null, state = "live") => ({ address: "7", state, status, cwd: "/p/threads/t001" });
  const t8 = { address: "8", state: "finished", status: null, cwd: "/work" };
  try {
    await until("最初の一覧", () => lastIs(seen, [t7("working"), t8]));
    // events と ls は並んで動くので、記録の順は決まらない
    assert.deepEqual(calls().find((c) => c[0] === "events"), ["events", "--filter", "status_changed,pane_spawned,pane_exited,pane_closed,pane_hibernated"]);
    ternEvent(statusChanged(7, "waiting_input"));
    await until("許可待ち", () => lastIs(seen, [t7("blocked"), t8]));
    ternEvent(statusChanged(7, "idle", "error"));
    await until("エラー", () => lastIs(seen, [t7("error"), t8]));
    const n = calls().filter((c) => c[0] === "ls").length;
    putLs([liveBlock(7, "/p/threads/t001"), keptOpenBlock(8), liveBlock(9, "/new")]);
    ternEvent({ event: "pane_spawned", pane: 9, by: 369 });
    await until("読み直した一覧", () => lastIs(seen, [t7("error"), t8, { address: "9", state: "live", status: null, cwd: "/new" }]));
    assert.equal(calls().filter((c) => c[0] === "ls").length, n + 1);
    ternEvent({ event: "pane_exited", pane: 9, status: 0 });
    ternEvent({ event: "pane_closed", pane: 7, by: 1 });
    await until("終わった・閉じた後の一覧", () => lastIs(seen, [t8, { address: "9", state: "finished", status: null, cwd: "/new" }]));
    // 同じ一覧になる行では渡さない
    const count = seen.length;
    ternEvent(statusChanged(7, "working"));
    ternEvent({ event: "title_changed", pane: 9, title: "x" });
    await sleep(300);
    assert.equal(seen.length, count);
  } finally {
    events.stop();
  }
  // tern events は終わらずに流すものなので、止めたら失敗の終了コード
  assert.equal((await events.done).code, 1);
});

test("hostEvents は ls を読んでいる間に届いた pane_spawned を捨てず、読み終えた後に ls をもう 1 回読む", async () => {
  putLs([liveBlock(7)]);
  put("gate-ls", "");
  const seen: ListTerminal[][] = [];
  const events = hostEvents((terminals) => seen.push(terminals));
  const lsCalls = () => calls().filter((c) => c[0] === "ls").length;
  try {
    await until("最初の ls の呼び出し", () => lsCalls() === 1);
    ternEvent({ event: "pane_spawned", pane: 9, by: 369 });
    // 行が届いて読み直しを頼むまで待ってから、最初の ls に応答させる
    await sleep(500);
    putLs([liveBlock(7), liveBlock(9, "/new")]);
    unlinkSync(join(fake, "gate-ls"));
    await until("読み直した一覧", () =>
      lastIs(seen, [{ address: "7", state: "live", status: null, cwd: "/work" }, { address: "9", state: "live", status: null, cwd: "/new" }]),
    );
    await until("ls の 2 回目", () => lsCalls() === 2);
  } finally {
    events.stop();
  }
});

test("hostEvents は events が終わったら、0 でも失敗の終了コードで終え、tern の stderr を出して最後の行を理由にする", async () => {
  putLs([liveBlock(7)]);
  put("exit-events", "4");
  let events: ReturnType<typeof hostEvents> | undefined;
  let done: unknown;
  const written = await stderrOf(async () => {
    events = hostEvents(() => {});
    done = await events.done;
  });
  events?.stop();
  assert.deepEqual(done, { code: 4, reason: "tern events failed" });
  assert.equal(written, "tern events failed\n");
  put("exit-events", "0");
  await stderrOf(async () => {
    events = hostEvents(() => {});
    done = await events.done;
  });
  events?.stop();
  assert.deepEqual(done, { code: 1, reason: "tern events failed" });
});

test("hostEvents は ls が失敗したら、流し続ける events をその子までまとめて止め、ls の終了コードと理由で終える。読めない形は 2", async () => {
  put("hang-events", "");
  put("after-hang-ls", "");
  put("exit-ls", "6");
  let events = hostEvents(() => {});
  assert.deepEqual(await events.done, { code: 6, reason: "tern ls failed" });
  assert.equal(await gone(await hangingPid()), true, "events の子が残った");
  events.stop();
  unlinkSync(join(fake, "exit-ls"));
  put("out-ls", '{"windows":[]}\n');
  events = hostEvents(() => {});
  const done = await events.done;
  events.stop();
  assert.equal(done.code, 2);
  assert.match(done.reason, /^tern ls --json の出力に sessions の配列がありません/);
});

test("hostEvents の stop は、流し続ける events をその子までまとめて止める", async () => {
  putLs([]);
  put("hang-events", "");
  const events = hostEvents(() => {});
  const pid = await hangingPid();
  events.stop();
  assert.equal((await events.done).code, 1);
  assert.equal(await gone(pid), true, "events の子が残った");
});

// pj ls は、この reject も host から読めなかった・受けられなくなった失敗として 1 行の理由にする（pj-ls.ts の listOnce・listForever）
test("tern を起動できなければ、hostTerminals と hostEvents の done は失敗を返さずに reject する", async () => {
  process.env.TERN_EXE = join(fake, "missing-tern");
  await assert.rejects(hostTerminals(["7"], 5000), { code: "ENOENT" });
  await assert.rejects(hostEvents(() => {}).done, { code: "ENOENT" });
});

// --- pj ls --json --watch（中核の bin を通す）

test("project.json の host が tern の pj ls --json --watch は、Tern の events の状態の変化で次の行を出す", async () => {
  const project = mkdtempSync(join(tmpdir(), "tern-pj-ls-"));
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo", host: "tern", coordinator: { terminal: "1" } }));
  mkdirSync(join(project, "threads", "t001"), { recursive: true });
  writeFileSync(
    join(project, "threads", "t001", "thread.json"),
    JSON.stringify({ id: "t001", title: "題", terminal: "7", startedAt: "2026-12-01T00:00:00Z" }),
  );
  putLs([liveBlock(7)]);
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_TERN: fake, TERN_EXE: join(fake, "tern"), PATH: "/usr/bin:/bin" };
  // 環境では Tern を選ばせない（project.json の host で選ぶことを確かめる）。hc も PATH に置かない
  delete env.TERN_PANE;
  const pjLs = fileURLToPath(new URL("../../core/src/bin/pj-ls.ts", import.meta.url));
  const child = spawn(process.execPath, [pjLs, project, "--json", "--watch"], { env, stdio: ["ignore", "pipe", "pipe"] });
  const lines: { threads: { status: string | null; group: string }[] }[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => lines.push(JSON.parse(line)));
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (s: string) => {
    stderr += s;
  });
  const lastThread = () => lines.at(-1)?.threads[0];
  const lastBecomes = async (status: string, group: string) => {
    await until(`最後の行が ${status}・${group}`, () => lastThread()?.status === status && lastThread()?.group === group).catch((e: Error) => {
      throw new Error(`${e.message}: ${JSON.stringify(lines.at(-1))} stderr: ${stderr}`);
    });
  };
  try {
    await until("最初の行", () => lines.length > 0).catch((e: Error) => {
      throw new Error(`${e.message}: stderr: ${stderr}`);
    });
    ternEvent(statusChanged(7, "working"));
    await lastBecomes("working", "作業中");
    ternEvent(statusChanged(7, "waiting_input"));
    await lastBecomes("blocked", "許可待ち");
    ternEvent(statusChanged(7, "idle", "error"));
    await lastBecomes("error", "エラー");
    ternEvent(statusChanged(7, "idle", "done"));
    await lastBecomes("idle", "未報告");
  } finally {
    child.kill("SIGTERM");
  }
  assert.equal(stderr, "");
});
