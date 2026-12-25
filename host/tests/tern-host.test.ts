// host の Tern 版（src/tern/host.ts）。偽の tern を TERN_EXE で渡し、約束の各操作が tern をどう呼び、出力をどう読み替えるかを
// 確かめる。bin のコマンドを通した host の選び方は tests/run.sh の open・start のテストで確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostDriver } from "../../core/src/lib/host.ts";
import host from "../src/tern/host.ts";

const {
  HOST_SESSION_LABEL,
  detect,
  hostFind,
  hostFindCommand,
  hostGet,
  hostKill,
  hostLaunch,
  hostName,
  hostRemoveCaptured,
  hostRunChild,
  hostScreen,
  hostSelf,
  hostStatus,
  hostStopCommand,
  hostWait,
} = host;

// 偽の tern。呼ばれた引数をタブ区切りの 1 行で log に足す。応答は $FAKE_TERN の下のファイルで決める。<コマンド> は最初の引数
// （agents wait だけは agents-wait）:
//   out-<コマンド>   そのコマンドの stdout
//   exit-<コマンド>  あれば、理由を stderr に出して、その中身の終了コードで終わる
//   quiet-<コマンド> あれば、exit-<コマンド> で終わるときに stderr に何も出さない
const FAKE_TERN = `#!/bin/bash
for a in "$@"; do printf '%s\\t' "$a"; done >> "$FAKE_TERN/log"
echo >> "$FAKE_TERN/log"
cmd="$1"
if [[ "$1" == agents && "\${2-}" == wait ]]; then cmd=agents-wait; fi
if [[ -f "$FAKE_TERN/out-$cmd" ]]; then cat "$FAKE_TERN/out-$cmd"; fi
if [[ -f "$FAKE_TERN/exit-$cmd" ]]; then
  [[ -f "$FAKE_TERN/quiet-$cmd" ]] || echo "tern $cmd failed" >&2
  exit "$(cat "$FAKE_TERN/exit-$cmd")"
fi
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

test("まだ作っていない操作は、関数の名前と理由つきで投げる（hostTerminals は reject）", async () => {
  const notYet = (name: string) => ({ message: `Tern の host では ${name} をまだ作っていません（#15 の子の issue で足します）` });
  // 中核は約束の型（HostDriver）の引数で呼ぶ
  const driver: HostDriver = host;
  assert.throws(() => driver.hostKeys("7", "enter"), notYet("hostKeys"));
  assert.throws(() => driver.hostSend("7", "本文"), notYet("hostSend"));
  assert.throws(() => driver.hostEvents(() => {}), notYet("hostEvents"));
  assert.throws(() => driver.hostAttach("7"), notYet("hostAttach"));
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
  // 退避中のブロックはタブ名が ls に出ないので、起動のコマンドにも入る会話の id そのもので探させ、止めるのに要る番号を出す
  assert.equal(
    hostFindCommand("s-1"),
    `tern ls --json | jq -r '.sessions[] | (.tabs[].blocks[], .parked[]) | select((.command // "") | contains("s-1")) | .id'`,
  );
});

test("hostGet は 0 でない終了コードで終わって live のまま残ったブロック（exited が null でない）を finished にし、process を読まない", () => {
  putLs([{ ...liveBlock(7), exited: 4, live: true }]);
  putAgents([]);
  assert.equal(JSON.parse((hostGet("7") as { json: string }).json).state, "finished");
  assert.deepEqual(calls(), [["ls", "--json"], ["agents", "--json"]]);
});

// --- 起動と停止（#157）

// coordinator（TERN_PANE）のセッションが一覧の先頭でない形。thread を表示中・先頭のセッションに置かないことを確かめる
function putSessions(sessions: object[]): void {
  put("out-ls", `${JSON.stringify({ sessions, detached: [] })}\n`);
}

const BLOCK = 81604378627;
const THREAD_ARGV = ["env", "CLAUDE_CONFIG_DIR=/c", "claude", "--session-id", "s-1"];

function putCoordinatorIn(coordinatorAt: "tab" | "parked"): void {
  const coordinator = { ...liveBlock(7), program: "/bin/zsh", args: [], command: null };
  putSessions([
    { id: 1, name: "shown", shown: true, tabs: [{ id: 2, name: "tab", blocks: [liveBlock(3)] }], parked: [] },
    {
      id: 5,
      name: "work",
      shown: false,
      tabs: [{ id: 6, name: "coordinator", blocks: coordinatorAt === "tab" ? [coordinator] : [] }],
      parked: coordinatorAt === "parked" ? [coordinator] : [],
    },
  ]);
  // tern new tab --json は整形された JSON を 3 行に分けて出す（Tern 1.0.4 の実機）
  put("out-new", `{\n  "session": 5,\n  "tab": 8,\n  "block": ${BLOCK}\n}\n`);
  put("out-rename", `{"block": ${BLOCK}}\n`);
  put("out-park", `{"block": ${BLOCK}}\n`);
}

for (const coordinatorAt of ["tab", "parked"] as const) {
  test(`hostLaunch は TERN_PANE のセッション（${coordinatorAt === "tab" ? "タブ" : "退避中"}のブロック）に起動し、印を付けて park し、ブロックの番号を返す`, () => {
    process.env.TERN_PANE = "7";
    putCoordinatorIn(coordinatorAt);
    let got: unknown;
    assert.equal(
      errorsOf(() => {
        got = hostLaunch("/w", "s-1", THREAD_ARGV);
      }),
      "",
    );
    assert.deepEqual(got, { ok: true, address: String(BLOCK) });
    assert.deepEqual(calls(), [
      ["ls", "--json"],
      ["new", "tab", "5", "--cwd", "/w", "--json", "--", ...THREAD_ARGV],
      ["rename", String(BLOCK), "thread.session=s-1", "--json"],
      ["park", String(BLOCK), "--json"],
    ]);
  });
}

test("hostLaunch は park が失敗しても成功を返し、理由（tern の stderr の最後の行か終了コード）を stderr に 1 行出す", () => {
  process.env.TERN_PANE = "7";
  putCoordinatorIn("tab");
  put("exit-park", "1");
  let got: unknown;
  assert.equal(
    errorsOf(() => {
      got = hostLaunch("/w", "s-1", THREAD_ARGV);
    }),
    "Tern でタブから外せなかったので、thread はタブのまま置きます: tern park failed\n",
  );
  assert.deepEqual(got, { ok: true, address: String(BLOCK) });
  put("quiet-park", "");
  put("exit-park", "3");
  assert.equal(
    errorsOf(() => {
      got = hostLaunch("/w", "s-1", THREAD_ARGV);
    }),
    "Tern でタブから外せなかったので、thread はタブのまま置きます: 終了コード 3\n",
  );
  assert.deepEqual(got, { ok: true, address: String(BLOCK) });
});

test("hostLaunch は TERN_PANE が無い・空なら tern を呼ばずに失敗を返す", () => {
  const expected = {
    ok: false,
    output: "Tern の pane の中で実行してください（TERN_PANE がありません）。thread を置く coordinator のセッションを決められません",
  };
  delete process.env.TERN_PANE;
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), expected);
  process.env.TERN_PANE = "";
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), expected);
  assert.deepEqual(calls(), []);
});

test("hostLaunch は ls にその pane が無い・ls を読めないとき、new を呼ばずに失敗を返す", () => {
  process.env.TERN_PANE = "99";
  putCoordinatorIn("tab");
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), { ok: false, output: "Tern の一覧に、この pane（99）を含むセッションがありません" });
  process.env.TERN_PANE = "7";
  put("exit-ls", "6");
  let got: unknown;
  assert.equal(
    errorsOf(() => {
      got = hostLaunch("/w", "s-1", THREAD_ARGV);
    }),
    "",
  );
  assert.deepEqual(got, { ok: false, output: "Tern の一覧（tern ls --json）を読めませんでした（終了コード 6。理由は上の出力）" });
  assert.deepEqual(calls(), [
    ["ls", "--json"],
    ["ls", "--json"],
  ]);
});

test("hostLaunch は new が失敗したら、または block の番号が無ければ、new の stdout を返して rename・park を呼ばない", () => {
  process.env.TERN_PANE = "7";
  putCoordinatorIn("tab");
  put("out-new", "no window\n\n");
  put("exit-new", "1");
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), { ok: false, output: "no window" });
  rmSync(join(fake, "exit-new"));
  put("out-new", '{"session": 5, "tab": 8}\n');
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), { ok: false, output: '{"session": 5, "tab": 8}' });
  put("out-new", "not json\n");
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), { ok: false, output: "not json" });
  assert.deepEqual(
    calls().map((c) => c[0]),
    ["ls", "new", "ls", "new", "ls", "new"],
  );
});

test("hostLaunch は rename が失敗したら park を呼ばずに失敗を返す", () => {
  process.env.TERN_PANE = "7";
  putCoordinatorIn("tab");
  put("exit-rename", "2");
  assert.deepEqual(hostLaunch("/w", "s-1", THREAD_ARGV), {
    ok: false,
    output: "Tern でタブに会話の id の印を付けられませんでした（終了コード 2）",
  });
  assert.deepEqual(
    calls().map((c) => c[0]),
    ["ls", "new", "rename"],
  );
});

test("hostFind はタブ名の印か起動のコマンドで、退避中・終わったブロックも含めて当たるブロックを ls の順に 1 つずつ返す", () => {
  const block = (id: number, command: string | null, extra: object = {}) => ({ ...liveBlock(id), program: "/bin/zsh", command, ...extra });
  putSessions([
    {
      id: 1,
      tabs: [
        // 印とコマンドの両方で当たるブロックは 1 つにする
        { id: 2, name: "thread.session=s-1", blocks: [block(3, "env claude --session-id s-1")] },
        { id: 4, name: "other", blocks: [block(5, "env claude --resume s-1 --model opus"), block(6, null)] },
        { id: 7, name: "thread.session=s-2", blocks: [block(8, "env claude --session-id s-2")] },
        // park に失敗してタブのまま置かれ、コマンドが読めない形でも印で当たる
        { id: 9, name: "thread.session=s-1", blocks: [block(10, null)] },
      ],
      parked: [block(11, "env CLAUDE_CONFIG_DIR=/c claude --session-id s-1"), block(12, "env claude --session-id s-2"), block(13, null)],
    },
    { id: 20, tabs: [], parked: [block(21, "env claude --resume s-1", { exited: 4 })] },
  ]);
  assert.deepEqual(hostFind("s-1"), { ok: true, addresses: ["3", "5", "10", "11", "21"] });
  assert.deepEqual(hostFind("s-2"), { ok: true, addresses: ["8", "12"] });
  assert.deepEqual(hostFind("s-3"), { ok: true, addresses: [] });
  assert.deepEqual(calls(), [
    ["ls", "--json"],
    ["ls", "--json"],
    ["ls", "--json"],
  ]);
});

test("hostFind は ls が失敗したらその終了コード、読めなければ 2 の失敗を返す", () => {
  put("exit-ls", "6");
  assert.deepEqual(hostFind("s-1"), { ok: false, code: 6 });
  rmSync(join(fake, "exit-ls"));
  put("out-ls", "not json\n");
  let got: unknown;
  assert.match(
    errorsOf(() => {
      got = hostFind("s-1");
    }),
    /^tern ls --json の出力を JSON として読めません/,
  );
  assert.deepEqual(got, { ok: false, code: 2 });
});

test("hostKill は tern close <ブロック> --json を呼び、失敗したらその終了コード", () => {
  assert.deepEqual(hostKill("7", "ignore"), { ok: true });
  assert.deepEqual(calls(), [["close", "7", "--json"]]);
  put("exit-close", "1");
  assert.deepEqual(hostKill("8", "ignore"), { ok: false, code: 1 });
});

test("hostKillQuietly は tern close を取り込みで呼び、失敗したら stdout の後に stderr を並べて末尾の改行を落として返す", () => {
  // 中核は約束の型（HostDriver）の引数で、coordinator の terminal も渡して呼ぶ
  const driver: HostDriver = host;
  put("out-close", '{"block": 7}\n');
  assert.deepEqual(driver.hostKillQuietly("7", "3"), { ok: true });
  assert.deepEqual(calls(), [["close", "7", "--json"]]);
  put("out-close", "partial\n");
  put("exit-close", "1");
  let got: unknown;
  assert.equal(
    errorsOf(() => {
      got = driver.hostKillQuietly("7", "");
    }),
    "",
  );
  assert.deepEqual(got, { ok: false, code: 1, output: "partial\ntern close failed" });
});

test("hostRemoveCaptured は、無いブロックなら close を呼ばずに成功し、残ったブロックは close する", () => {
  putLs([liveBlock(3)], [{ ...liveBlock(9), exited: 1 }]);
  assert.deepEqual(hostRemoveCaptured("7"), { ok: true });
  assert.deepEqual(calls(), [["ls", "--json"]]);
  assert.deepEqual(hostRemoveCaptured("9"), { ok: true });
  assert.deepEqual(hostRemoveCaptured("3"), { ok: true });
  assert.deepEqual(calls().slice(1), [
    ["ls", "--json"],
    ["close", "9", "--json"],
    ["ls", "--json"],
    ["close", "3", "--json"],
  ]);
  put("exit-close", "1");
  assert.deepEqual(hostRemoveCaptured("3"), { ok: false, code: 1, output: "tern close failed" });
});

test("hostRemoveCaptured は ls が失敗したら、その終了コードと理由の失敗を返し close を呼ばない", () => {
  put("exit-ls", "6");
  assert.deepEqual(hostRemoveCaptured("7"), {
    ok: false,
    code: 6,
    output: "Tern の一覧（tern ls --json）を読めませんでした（終了コード 6。理由は上の出力）",
  });
  assert.deepEqual(calls(), [["ls", "--json"]]);
});

async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("待ちきれませんでした");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("hostRunChild は tern を呼ばず、cwd と argv で補助を裏のプロセスとして起動してすぐ戻る", async () => {
  const work = mkdtempSync(join(tmpdir(), "tern-child-"));
  const helper = join(fake, "helper");
  const out = join(fake, "helper-out");
  writeFileSync(helper, `#!/bin/bash\n{ pwd -P; printf '%s\\n' "$@"; } > "${out}.tmp" && mv "${out}.tmp" "${out}"\n`);
  chmodSync(helper, 0o755);
  assert.deepEqual(hostRunChild(work, [helper, "a b", "--x"]), { ok: true });
  await until(() => existsSync(out));
  assert.equal(readFileSync(out, "utf8"), `${realpathSync(work)}\na b\n--x\n`);
  assert.deepEqual(calls(), []);
});

test("hostRunChild は起動できなければ理由を stderr に出して 127 の失敗を返し、後から来る error で落ちない", async () => {
  const error = console.error;
  let written = "";
  console.error = (...args: unknown[]) => {
    written += `${args.join(" ")}\n`;
  };
  try {
    const missing = join(fake, "missing-helper");
    assert.deepEqual(hostRunChild(fake, [missing]), { ok: false, code: 127 });
    assert.equal(written, `${missing} を ${fake} で起動できませんでした（コマンドか作業フォルダがありません）\n`);
    await until(() => written.includes("を起動できなかった理由"));
    assert.match(written, /を起動できなかった理由: .*ENOENT/);
  } finally {
    console.error = error;
  }
});
