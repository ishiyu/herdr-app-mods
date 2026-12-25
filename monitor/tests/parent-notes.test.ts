// thread の終了と許可待ちの知らせの部品（src/parent-notes/monitor.ts）。host の答え・thread の terminal の様子の読み取り（偽の Tern）・
// coordinator の確かめ・送信を差し替え、周期を何度か回して、何をいつ送るかを確かめる。thread のフォルダは一時フォルダに本物を置く。
// 止める所が印を書くことは core/tests/run.sh（test_cleanup_marks_stopped_thread・test_message_chrome_restart_marks_stopped_terminal）、
// 親に自分で知らせる host（偽の hc）の見張りが送らないことは test_watch_leaves_parent_notes_to_hc で確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ListTerminal, TerminalsRead } from "../../core/src/lib/host.ts";
import { parentNotesCheck, type ParentNotesDeps } from "../src/parent-notes/monitor.ts";

let project = "";
let errors: string[] = [];
const originalError = console.error;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "parent-notes-"));
  mkdirSync(join(project, "threads"));
  errors = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(" "));
  };
});

afterEach(() => {
  console.error = originalError;
  rmSync(project, { recursive: true, force: true });
});

function thread(id: string, fields: Record<string, unknown>): string {
  const dir = join(project, "threads", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "thread.json"), JSON.stringify(fields));
  return dir;
}

const live = (address: string, status: string | null = "working"): ListTerminal => ({ address, state: "live", status, cwd: null });
const finished = (address: string): ListTerminal => ({ address, state: "finished", status: null, cwd: null });

// 偽の Tern と coordinator。screens は周期ごとに返す様子（先頭から 1 つずつ使う）、sent は送った本文、asked は様子を聞いた terminal
function fake(screens: TerminalsRead[], over: Partial<ParentNotesDeps> = {}) {
  const sent: string[] = [];
  const asked: string[][] = [];
  const deps: ParentNotesDeps = {
    notifiesParent: () => false,
    terminals: async (addresses) => {
      asked.push(addresses);
      const next = screens.shift();
      if (next === undefined) throw new Error("周期の数より様子が少ない");
      return next;
    },
    readyCoordinator: () => "c1",
    send: (coordinator, text) => {
      assert.equal(coordinator, "c1");
      sent.push(text);
      return true;
    },
    ...over,
  };
  const check = parentNotesCheck(deps);
  const tick = () => check({ projectDir: project, now: 0, inCharge: () => true });
  return { sent, asked, tick };
}

const ok = (...terminals: ListTerminal[]): TerminalsRead => ({ ok: true, terminals });
const exitedOf = (id: string, terminal: string) =>
  `[thread ${id} exited] thread の terminal（${terminal}）が終わりました。local projects の片付け・引き継ぎで止めたものではありません（user が thread の画面で止めたか、異常終了）。どの thread が止まったかを 1 文で user に伝えてください。`;
const blockedOf = (id: string) =>
  `[thread ${id} blocked] thread が許可の確認で止まっています。許可の確認には user が thread の画面で答えます。user に伝えず、thread の画面も読みに行かず、「.」だけを返してターンを終えてください。`;

test("動いていた thread の terminal が無くなると、[thread <id> exited] を 1 回だけ送る（3 周期目に送り直さない）", async () => {
  thread("t001", { terminal: "p1" });
  const { sent, asked, tick } = fake([ok(live("p1")), ok(), ok()]);
  await tick();
  assert.deepEqual(sent, []);
  await tick();
  assert.deepEqual(sent, [exitedOf("t001", "p1")]);
  await tick();
  assert.deepEqual(sent, [exitedOf("t001", "p1")]);
  assert.deepEqual(asked, [["p1"], ["p1"], ["p1"]]);
  assert.deepEqual(errors, []);
});

test("terminal が残っていても state が finished（0 でない終了コードで残ったブロック）なら、終了として 1 回送る", async () => {
  thread("t001", { terminal: "p1" });
  const { sent, tick } = fake([ok(live("p1")), ok(finished("p1")), ok(finished("p1"))]);
  await tick();
  await tick();
  await tick();
  assert.deepEqual(sent, [exitedOf("t001", "p1")]);
});

test("stopping の印がその terminal の thread は見ず、終了を送らない。印が別の terminal（再開の前のもの）なら送る", async () => {
  const stopped = thread("t001", { terminal: "p1" });
  const resumed = thread("t002", { terminal: "p2" });
  writeFileSync(join(stopped, "stopping"), "p1\n");
  writeFileSync(join(resumed, "stopping"), "p0\n");
  const { sent, asked, tick } = fake([ok(live("p2")), ok()]);
  await tick();
  await tick();
  assert.deepEqual(asked, [["p2"], ["p2"]]);
  assert.deepEqual(sent, [exitedOf("t002", "p2")]);
});

test("様子を読んだ後に片付けが印を書いた・threads/.deleted/ へ移した thread の終了は送らない", async () => {
  const marked = thread("t001", { terminal: "p1" });
  const moved = thread("t002", { terminal: "p2" });
  const sent: string[] = [];
  let round = 0;
  const { tick } = fake([ok(live("p1"), live("p2")), ok()], {
    // 2 周期目は、様子を読んだ後・送る前に片付けが止めて移した形にする
    readyCoordinator: () => {
      if (round === 1) {
        writeFileSync(join(marked, "stopping"), "p1\n");
        mkdirSync(join(project, "threads", ".deleted"));
        renameSync(moved, join(project, "threads", ".deleted", "t002"));
      }
      return "c1";
    },
    send: (_, text) => (sent.push(text), true),
  });
  await tick();
  round = 1;
  await tick();
  assert.deepEqual(sent, []);
});

test("supersededBy のある（引き継いだ）thread は見ず、終了を送らない", async () => {
  thread("t001", { terminal: "p1", supersededBy: "t002" });
  thread("t002", { terminal: "p2" });
  const { sent, asked, tick } = fake([ok(live("p2")), ok(live("p2"))]);
  await tick();
  await tick();
  assert.deepEqual(asked, [["p2"], ["p2"]]);
  assert.deepEqual(sent, []);
});

test("一度も動いているのを見ていない thread（見張りが起動する前に終わった）の終了は送らない", async () => {
  thread("t001", { terminal: "p1" });
  thread("t002", { terminal: "p2" });
  const { sent, tick } = fake([ok(finished("p2")), ok(finished("p2")), ok()]);
  await tick();
  await tick();
  await tick();
  assert.deepEqual(sent, []);
});

test("blocked が続く間は許可待ちを 1 回だけ送り、blocked でない様子を挟んだ次の blocked でまた 1 回送る", async () => {
  thread("t001", { terminal: "p1" });
  const { sent, tick } = fake([
    ok(live("p1", "blocked")),
    ok(live("p1", "blocked")),
    ok(live("p1", "idle")),
    ok(live("p1", "blocked")),
    ok(live("p1", "blocked")),
  ]);
  await tick();
  assert.deepEqual(sent, [blockedOf("t001")]);
  await tick();
  assert.deepEqual(sent, [blockedOf("t001")]);
  await tick();
  await tick();
  await tick();
  assert.deepEqual(sent, [blockedOf("t001"), blockedOf("t001")]);
});

test("送れなかった知らせは知らせ済みにせず、次の周期で送り直す。coordinator が受けられない周期も送り直す", async () => {
  thread("t001", { terminal: "p1" });
  thread("t002", { terminal: "p2" });
  const sent: string[] = [];
  let failing = true;
  let ready = true;
  const { tick } = fake([ok(live("p1", "blocked"), live("p2")), ok(live("p1", "blocked")), ok(live("p1", "blocked")), ok(live("p1", "blocked"))], {
    readyCoordinator: () => (ready ? "c1" : null),
    send: (_, text) => {
      if (failing) return false;
      sent.push(text);
      return true;
    },
  });
  await tick();
  await tick();
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, [
    "t001 の許可待ちを coordinator に送れませんでした。次の見張りで送り直します",
    "t001 の許可待ちを coordinator に送れませんでした。次の見張りで送り直します",
    "t002 の終了を coordinator に送れませんでした。次の見張りで送り直します",
  ]);
  failing = false;
  ready = false;
  await tick();
  assert.deepEqual(sent, []);
  ready = true;
  await tick();
  assert.deepEqual(sent, [blockedOf("t001"), exitedOf("t002", "p2")]);
});

test("見張りが担当でなくなったら、残りの知らせを送らない", async () => {
  thread("t001", { terminal: "p1" });
  const sent: string[] = [];
  const check = parentNotesCheck({
    notifiesParent: () => false,
    terminals: async () => ok(live("p1", "blocked")),
    readyCoordinator: () => "c1",
    send: (_, text) => (sent.push(text), true),
  });
  await check({ projectDir: project, now: 0, inCharge: () => false });
  assert.deepEqual(sent, []);
  await check({ projectDir: project, now: 0, inCharge: () => true });
  assert.deepEqual(sent, [blockedOf("t001")]);
});

test("host の答えが「親に自分で知らせる」なら、様子を読まず何も送らない", async () => {
  thread("t001", { terminal: "p1" });
  const { sent, asked, tick } = fake([], { notifiesParent: () => true });
  await tick();
  await tick();
  assert.deepEqual(asked, []);
  assert.deepEqual(sent, []);
});

test("様子を読めなければ理由を出して何も送らず、次の周期で見直す", async () => {
  thread("t001", { terminal: "p1" });
  const { sent, tick } = fake([ok(live("p1")), { ok: false, reason: "tern が応えない" }, ok()]);
  await tick();
  await tick();
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, ["thread の terminal の様子を読めませんでした（次の周期で見直します）: tern が応えない"]);
  await tick();
  assert.deepEqual(sent, [exitedOf("t001", "p1")]);
});

test("見る thread が無ければ様子を読まない。読めない thread.json は理由を出して飛ばす", async () => {
  thread("t001", { terminal: "" });
  const broken = join(project, "threads", "t002");
  mkdirSync(broken);
  writeFileSync(join(broken, "thread.json"), '{"terminal":');
  const { sent, asked, tick } = fake([]);
  await tick();
  assert.deepEqual(asked, []);
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, [`${join(broken, "thread.json")} を読めません`]);
});
