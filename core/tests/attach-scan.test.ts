// relay の --attach で添えるフォルダの見回り（src/lib/attach-scan.ts）。relay を通した断り方と写し方は
// tests/run.sh の test_relay_attach_problems_send_nothing
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isEnvName, scanDir } from "../src/lib/attach-scan.ts";

function scratchDir(): string {
  return mkdtempSync(join(tmpdir(), "attach-scan-"));
}

test("通常のファイルが上限を超えたら、最後まで数えずに止める（サブフォルダの中でも）", () => {
  const root = scratchDir();
  for (const sub of ["a", "b", "c"]) {
    mkdirSync(join(root, sub));
    for (let i = 0; i < 100; i++) writeFileSync(join(root, sub, `f${i}`), "x");
  }
  const scanned = scanDir(root, 100);
  assert.equal(scanned.over, true);
  assert.equal(scanned.files, 101);
});

test("通常のファイルがちょうど上限の数なら止めず、大きさは中身の合計", () => {
  const root = scratchDir();
  mkdirSync(join(root, "sub"));
  let bytes = 0;
  for (let i = 0; i < 100; i++) {
    const content = "y".repeat(i);
    writeFileSync(join(root, i % 2 === 0 ? "sub" : ".", `f${i}`), content);
    bytes += content.length;
  }
  const scanned = scanDir(root, 100);
  assert.equal(scanned.over, false);
  assert.equal(scanned.files, 100);
  assert.equal(scanned.bytes, bytes);
});

// relay は、それまでの --attach で上限ちょうどになったフォルダに 0 を渡す
test("上限が 0 なら、空のフォルダは通り、ファイルが 1 つでもあれば止める", () => {
  const empty = scratchDir();
  mkdirSync(join(empty, "sub"));
  assert.deepEqual(scanDir(empty, 0), { env: null, other: null, bytes: 0, files: 0, over: false });
  const one = scratchDir();
  writeFileSync(join(one, "f"), "x");
  const scanned = scanDir(one, 0);
  assert.equal(scanned.over, true);
  assert.equal(scanned.files, 1);
});

test("上限の内なら、.env の名前のものとシンボリックリンクを返す", () => {
  const root = scratchDir();
  writeFileSync(join(root, "a.md"), "a");
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "sub", ".env.local"), "SECRET=1");
  symlinkSync(join(root, "a.md"), join(root, "link.md"));
  const scanned = scanDir(root, 100);
  assert.equal(scanned.over, false);
  assert.equal(scanned.env, join(root, "sub", ".env.local"));
  assert.equal(scanned.other, join(root, "link.md"));
  assert.equal(scanned.files, 2);
});

test(".env と .env. で始まる名前だけを .env とみなす", () => {
  assert.equal(isEnvName(".env"), true);
  assert.equal(isEnvName(".env.local"), true);
  assert.equal(isEnvName(".envrc"), false);
  assert.equal(isEnvName("a.env"), false);
});
