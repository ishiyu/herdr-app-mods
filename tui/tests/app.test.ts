import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { App, PJ, type Controls } from "../src/lib/app.ts";
import type { ListedThread } from "../src/lib/screen.ts";

const FAKE_PJ = fileURLToPath(new URL("./fixtures/fake-pj", import.meta.url));
const P = "/repo/.local/local-projects/p";
const QUESTION = "# t002 の質問\n\n### A: 右\n";
const listing = (threads: ListedThread[]) => ({ version: 1, project: P, umbrella: "", tabs: { 要対応: threads.length, 作業中: 0, 待ち: 0, 対応完了: 0 }, threads });
const thread = (id: string, over: Partial<ListedThread> = {}) => ({
  id, title: `${id} の題名`, model: null, startedAt: "2026-12-05T00:00:00Z", tab: "要対応", group: "あなた待ち", terminal: null, status: null,
  summary: "", report: null, question: null, questionText: null, questionPending: false, ...over,
});

// 偽の pj の振る舞いを書くフォルダを作り、App を偽の pj で動かす
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "tui-app-"));
  process.env.FAKE_PJ_DIR = dir;
  const app = new App(P, { pj: FAKE_PJ, retryMs: 50 });
  const script = (name: string, body: string) => writeFile(join(dir, name), body);
  const calls = async () => (await readFile(join(dir, "calls"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  const done = async () => {
    app.close();
    await rm(dir, { recursive: true });
  };
  return { app, script, calls, done };
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`${what} にならない`);
}

const json = (x: unknown) => `'${JSON.stringify(x)}'`;

test("pj は TUI のフォルダからの相対パス（repo の core/src/bin/pj）で呼ぶ", async () => {
  assert.match(PJ, /\/core\/src\/bin\/pj$/);
  assert.ok((await readdir(fileURLToPath(new URL("../../core/src/bin/", import.meta.url)))).includes("pj"));
});

test("一覧は pj ls --json --watch の行を描き、stderr の最後の 1 行を上に出して、次の一覧の行で消す", async () => {
  const { app, script, calls, done } = await setup();
  try {
    await script("ls.1.sh", [
      `echo ${json(listing([thread("t001")]))}`,
      "/bin/sleep 0.3",
      "echo '前の行' >&2",
      "echo '読めないファイルがあります: threads/t001/status.json を JSON として読めません' >&2",
      "/bin/sleep 0.3",
      `echo ${json(listing([thread("t001"), thread("t002")]))}`,
    ].join("\n"));
    app.start();
    await until(() => app.screen.threads().length === 1, "最初の一覧");
    assert.deepEqual(await calls(), [`ls ${P} --json --watch`]);
    await until(() => app.screen.errors.list === "読めないファイルがあります: threads/t001/status.json を JSON として読めません", "stderr の最後の行");
    assert.equal(app.screen.threads().length, 1);
    await until(() => app.screen.threads().length === 2, "次の一覧");
    assert.equal(app.screen.errors.list, "");
  } finally {
    await done();
  }
});

test("pj ls --watch が終わったら理由を出してつなぎ直す", async () => {
  const { app, script, calls, done } = await setup();
  try {
    await script("ls.1.sh", "echo 'terminal の様子を host から受けられなくなりました（connection refused）' >&2\nexit 1");
    await script("ls.2.sh", `echo ${json(listing([thread("t001")]))}`);
    app.start();
    await until(() => /^pj ls が終わりました（terminal の様子を host から受けられなくなりました（connection refused））/.test(app.screen.errors.list ?? ""), "終わった理由");
    await until(() => app.screen.threads().length === 1, "つなぎ直した後の一覧");
    assert.equal(app.screen.errors.list, "");
    assert.deepEqual(await calls(), [`ls ${P} --json --watch`, `ls ${P} --json --watch`]);
  } finally {
    await done();
  }
});

test("回答欄の答えは pj answer で送り、送れなかったら stderr を回答欄の下に出す", async () => {
  const { app, script, calls, done } = await setup();
  try {
    app.screen.setListing(listing([thread("t002", { question: "t002 の質問", questionText: QUESTION })]));
    await script("answer.1.sh", "echo 'coordinator が許可の確認で止まっているので、送っていません' >&2\nexit 1");
    const s = app.screen;
    s.render(80, 24);
    s.key("", { return: true });
    s.key("A", {});
    const action = s.key("s", { ctrl: true });
    await app.handle(action, {} as Controls);
    await until(() => s.answerState!.kind !== "sending", "送り終わる");
    assert.deepEqual(await calls(), [`answer ${P} t002 t002 は A。（一覧の回答欄から）`]);
    assert.deepEqual({ kind: s.answerState!.kind, text: s.answerState!.text }, { kind: "error", text: "coordinator が許可の確認で止まっているので、送っていません" });
    // 送れたら質問の画面を閉じる
    const again = s.key("s", { ctrl: true });
    await app.handle(again, {} as Controls);
    await until(() => s.answerState!.kind === "sent", "送れた");
    assert.equal(s.detail, null);
  } finally {
    await done();
  }
});

test("thread の画面は端末を渡して pj attach で開き、開けなかったら stderr の最後の行を一言で出す", async () => {
  const { app, script, calls, done } = await setup();
  try {
    const during: string[] = [];
    const suspendTerminal = async (fn: () => Promise<void>) => {
      during.push("suspend");
      await fn();
      during.push("resume");
    };
    await app.handle({ type: "attach", id: "t001" }, { suspendTerminal } as Controls);
    assert.deepEqual(await calls(), [`attach ${P} t001`]);
    assert.deepEqual(during, ["suspend", "resume"]);
    assert.equal(app.screen.notice, null, "開けたら何も出さない");

    await script("attach.2.sh", "echo '前の行' >&2\necho 'thread t001 の terminal（a1）は動いていません（止まった thread は message で再開できます）' >&2\nexit 1");
    await app.handle({ type: "attach", id: "t001" }, { suspendTerminal } as Controls);
    assert.equal(app.screen.notice!.text, "thread t001 の terminal（a1）は動いていません（止まった thread は message で再開できます）");
  } finally {
    await done();
  }
});

test("thread の画面は pj hide で隠し、端末は渡さず、隠せなかったら stderr の最後の行を一言で出す", async () => {
  const { app, script, calls, done } = await setup();
  try {
    const suspendTerminal = async () => assert.fail("隠すときに端末を渡した");
    await app.handle({ type: "hide", id: "t001" }, { suspendTerminal } as unknown as Controls);
    assert.deepEqual(await calls(), [`hide ${P} t001`]);
    assert.equal(app.screen.notice, null, "隠せたら何も出さない");

    await script("hide.2.sh", "echo '前の行' >&2\necho 'この host（hc）では thread の画面を隠しません' >&2\nexit 1");
    await app.handle({ type: "hide", id: "t001" }, { suspendTerminal } as unknown as Controls);
    assert.equal(app.screen.notice!.text, "この host（hc）では thread の画面を隠しません");

    await script("hide.3.sh", "exit 3");
    await app.handle({ type: "hide", id: "t001" }, { suspendTerminal } as unknown as Controls);
    assert.equal(app.screen.notice!.text, "pj hide が終了コード 3 で終わりました");
  } finally {
    await done();
  }
});

// 完了条件: TUI は hc・Herdr・Tern を直接呼ばず、thread のファイル・project.json を読まず、一覧の判定もしない
test("TUI のコードは hc・Herdr・Tern・coordinator.bin・thread のファイルに触らず、state.js の一覧の判定を呼ばない", async () => {
  const files = ["../src/main.ts", ...(await readdir(fileURLToPath(new URL("../src/lib/", import.meta.url)))).map((f) => `../src/lib/${f}`)];
  for (const rel of files) {
    const text = await readFile(new URL(rel, import.meta.url), "utf8");
    const code = text.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
    for (const banned of [/["'`]hc["'`\s]/, /herdr-app/, /\btern\b/i, /coordinator\.bin|coordinator\?\.bin/, /\/threads\b/, /readFile|fs\.watch|\bwatch\(/,
      /\browsOf\(|\bunreadThreadIds\(|\btabCountsOf\(|\bgroupOf\(|\bsummaryOf\(|\bumbrellaLabel\(/]) {
      assert.doesNotMatch(code, banned, `${rel} に ${banned} がある`);
    }
  }
});
