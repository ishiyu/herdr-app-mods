import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, rename, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadFiles, changeOf } from "../src/bin/thread-files.mjs";

async function project() {
  const dir = await mkdtemp(join(tmpdir(), "thread-files-"));
  await mkdir(join(dir, "threads"));
  return dir;
}

async function thread(dir, id, { question, status } = {}) {
  const t = join(dir, "threads", id);
  await mkdir(t, { recursive: true });
  await writeFile(join(t, "thread.json"), JSON.stringify({ id, title: `${id} の題名`, terminal: `x${id}`, startedAt: "2026-12-05T00:00:00Z" }));
  if (status) await writeFile(join(t, "status.json"), JSON.stringify(status));
  if (question !== undefined) await writeFile(join(t, "question.md"), question);
}

// mtime の粒度より速く書き直しても違いが出るよう、時刻を進める
async function touch(path, seconds) {
  const at = new Date(Date.now() + seconds * 1000);
  await utimes(path, at, at);
}

test("fs.watch のパスを読み直す対象にする", () => {
  assert.deepEqual(changeOf("t3/question.md"), { id: "t3", file: "question" });
  assert.deepEqual(changeOf("t3/status.json"), { id: "t3", file: "status" });
  assert.deepEqual(changeOf("t3/thread.json"), { id: "t3", file: "thread" });
  assert.deepEqual(changeOf("t3/report-current"), { id: "t3", file: "current" });
  assert.equal(changeOf("t3/input-id"), null);
  assert.deepEqual(changeOf("t3"), { id: "t3", file: "dir" });
  assert.deepEqual(changeOf(".deleted/t3"), { id: "t3", file: "dir" });
  assert.deepEqual(changeOf("t3/questions/20261205T000000Z.md"), { id: "t3", file: "question" });
  assert.equal(changeOf("t3/report.md"), null);
  assert.equal(changeOf("t3/reports/x.md"), null);
  assert.equal(changeOf(".deleted/t3/question.md"), null);
  assert.deepEqual(changeOf(null), { sweep: true });
});

test("初回は全部の thread を読み、mod の read() と同じ形で返す。thread.json の無い thread は出さない", async () => {
  const dir = await project();
  try {
    await thread(dir, "t1", { status: { status: "done", at: "a", summary: "s" } });
    await thread(dir, "t2", { question: "# 質問\n" });
    await mkdir(join(dir, "threads", "t3"));
    const files = new ThreadFiles(dir);
    await files.loadAll();
    const threads = files.threads();
    assert.deepEqual(threads.map((t) => t.id), ["t1", "t2"]);
    assert.equal(threads[0].report.summary, "s");
    assert.equal(threads[0].question, null);
    assert.equal(threads[1].question, "# 質問\n");
    assert.equal(threads[1].report, null);
    // 開いたのはあるファイルだけ（無いファイルは stat で分かる）
    assert.equal(files.opened, 4);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("見比べは変わったファイルだけを開き、質問の出入りとフォルダの移動を拾う", async () => {
  const dir = await project();
  try {
    await thread(dir, "t1");
    await thread(dir, "t2");
    let changes = 0;
    const files = new ThreadFiles(dir, { onChange: () => changes++ });
    await files.loadAll();
    const opened = files.opened;
    changes = 0;
    await files.sweep();
    assert.equal(files.opened, opened, "変わっていなければ開かない");
    assert.equal(changes, 0);

    await writeFile(join(dir, "threads", "t2", "question.md"), "# 問い\n");
    await files.handleWatch("t2/question.md");
    assert.equal(files.opened, opened + 1);
    assert.equal(files.threads().find((t) => t.id === "t2").question, "# 問い\n");

    // 回答済み: questions/ へ移る
    await mkdir(join(dir, "threads", "t2", "questions"));
    await rename(join(dir, "threads", "t2", "question.md"), join(dir, "threads", "t2", "questions", "x.md"));
    await files.handleWatch("t2/questions/x.md");
    assert.equal(files.threads().find((t) => t.id === "t2").question, null);

    // 片付け: .deleted/ へ移る
    await mkdir(join(dir, "threads", ".deleted"));
    await rename(join(dir, "threads", "t1"), join(dir, "threads", ".deleted", "t1"));
    await files.handleWatch(".deleted/t1");
    assert.deepEqual(files.threads().map((t) => t.id), ["t2"]);

    // 監視が取りこぼした報告を、見比べで拾う
    await writeFile(join(dir, "threads", "t2", "status.json"), JSON.stringify({ status: "done", at: "b", summary: "後から" }));
    await files.sweep();
    assert.equal(files.threads()[0].report.summary, "後から");
    // 新しい thread のフォルダを、見比べで拾う
    await thread(dir, "t3");
    await files.sweep();
    assert.deepEqual(files.threads().map((t) => t.id), ["t2", "t3"]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("報告の印の出入りを拾い、印の変化では status.json も読み直す", async () => {
  const dir = await project();
  try {
    await thread(dir, "t1", { status: { status: "waiting", at: "a", summary: "前" } });
    const files = new ThreadFiles(dir);
    await files.loadAll();
    assert.equal(files.threads()[0].current, null);
    // bin/report: status.json を書き終えてから印を置く。status.json の変化の知らせは取りこぼした
    const status = join(dir, "threads", "t1", "status.json");
    await writeFile(status, JSON.stringify({ status: "done", at: "b", summary: "後" }));
    await touch(status, 5);
    await writeFile(join(dir, "threads", "t1", "report-current"), "done b\n");
    await files.handleWatch("t1/report-current");
    assert.deepEqual(files.threads()[0].current, { status: "done", at: "b" });
    assert.equal(files.threads()[0].report.summary, "後");
    // 入力を受けた
    await rm(join(dir, "threads", "t1", "report-current"));
    await files.handleWatch("t1/report-current");
    assert.equal(files.threads()[0].current, null);
    assert.equal(files.threads()[0].report.summary, "後");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("書きかけの JSON は前の値を残し、次の見比べで読み直す。読めないファイルの名前を理由に書く", async () => {
  const dir = await project();
  try {
    await thread(dir, "t1", { status: { status: "waiting", at: "a", summary: "前" } });
    const files = new ThreadFiles(dir);
    await files.loadAll();
    const path = join(dir, "threads", "t1", "status.json");
    await writeFile(path, "{\"status\":");
    await touch(path, 5);
    await files.refresh("t1");
    assert.equal(files.threads()[0].report.summary, "前");
    assert.equal(files.errors().length, 1);
    assert.match(files.errors()[0], /^threads\/t1\/status\.json を JSON として読めません: /);
    await writeFile(path, JSON.stringify({ status: "done", at: "b", summary: "後" }));
    await touch(path, 10);
    await files.sweep();
    assert.equal(files.threads()[0].report.summary, "後");
    assert.equal(files.errors().length, 0);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("読めないファイルのある thread は、ほかのファイルの知らせでも読めないまま理由を消さない", async () => {
  const dir = await project();
  try {
    await thread(dir, "t1", { status: { status: "waiting", at: "a", summary: "前" } });
    const files = new ThreadFiles(dir);
    await files.loadAll();
    const path = join(dir, "threads", "t1", "status.json");
    await writeFile(path, "{\"status\":");
    await touch(path, 5);
    await files.handleWatch("t1/status.json");
    assert.equal(files.errors().length, 1);
    // 質問の書き込みの知らせ（question.md だけを見る）でも、壊れた status.json を読み直して理由を残す
    await writeFile(join(dir, "threads", "t1", "question.md"), "# 問い\n");
    await files.handleWatch("t1/question.md");
    assert.equal(files.errors().length, 1);
    assert.equal(files.threads()[0].question, null, "読めない間は前の値のまま");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("threads/ が無ければ読み込みに失敗する（bin/open が作るので、無いのは壊れた project）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "thread-files-"));
  try {
    const files = new ThreadFiles(dir);
    await assert.rejects(files.loadAll(), { code: "ENOENT" });
    await assert.rejects(files.sweep(), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true });
  }
});
