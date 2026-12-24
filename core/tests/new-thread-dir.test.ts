// threads/<id>/ の採番（src/lib/new-thread-dir.ts）。ask を通した採番は tests/run.sh の test_ask_creates_question_only_row、
// 採番できないときに thread.json を書かないことは test_thread_json_kept_when_write_fails
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newThreadDir } from "../src/lib/new-thread-dir.ts";

function projectDir(): string {
  return mkdtempSync(join(tmpdir(), "new-thread-dir-"));
}

// console.error に出した文を集めながら fn を呼ぶ
function capturingErrors<T>(fn: () => T): { value: T; errors: string[] } {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  try {
    return { value: fn(), errors };
  } finally {
    console.error = original;
  }
}

test("threads/ を作り、t001 から順に空いている番号のフォルダを取る", () => {
  const dir = projectDir();
  assert.equal(newThreadDir(dir), "t001");
  assert.equal(newThreadDir(dir), "t002");
  mkdirSync(join(dir, "threads", "t003"));
  assert.equal(newThreadDir(dir), "t004");
  assert.deepEqual(readdirSync(join(dir, "threads")).sort(), ["t001", "t002", "t003", "t004"]);
});

test("片付けた thread の id（threads/.deleted/<id>）は使い直さない", () => {
  const dir = projectDir();
  mkdirSync(join(dir, "threads", ".deleted", "t001"), { recursive: true });
  mkdirSync(join(dir, "threads", ".deleted", "t002"));
  assert.equal(newThreadDir(dir), "t003");
  assert.equal(existsSync(join(dir, "threads", "t001")), false);
});

test("取れなければ bash の版と同じ文を出して null を返し、フォルダを作らない", () => {
  const dir = projectDir();
  const threads = join(dir, "threads");
  mkdirSync(threads);
  chmodSync(threads, 0o555);
  try {
    const { value, errors } = capturingErrors(() => newThreadDir(dir));
    assert.equal(value, null);
    assert.deepEqual(errors, [`thread の id を採番できません: ${threads}`]);
    assert.deepEqual(readdirSync(threads), []);
  } finally {
    chmodSync(threads, 0o755);
  }
});

test("t999 まで埋まっていれば取れない", () => {
  const dir = projectDir();
  for (let n = 1; n <= 999; n++) mkdirSync(join(dir, "threads", `t${String(n).padStart(3, "0")}`), { recursive: true });
  const { value, errors } = capturingErrors(() => newThreadDir(dir));
  assert.equal(value, null);
  assert.deepEqual(errors, [`thread の id を採番できません: ${join(dir, "threads")}`]);
});
