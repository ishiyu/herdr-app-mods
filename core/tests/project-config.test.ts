// project.json を読む関数とファイルの有無を調べる関数（src/lib/project-config.ts）。コマンドを通した振る舞いは tests/run.sh の
// test_describe_*・test_umbrella_*・test_connectors_*・test_ts_commands_report_unreadable_project_json_in_one_line
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFileOrThrow, readProjectConfig } from "../src/lib/project-config.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "project-config-"));
}

test("isFileOrThrow は bash の [[ -f ]] と同じく、無いもの・途中がファイルのもの・フォルダを false、ファイルを true にする", () => {
  const dir = tempDir();
  writeFileSync(join(dir, "file"), "{}");
  mkdirSync(join(dir, "folder"));
  assert.equal(isFileOrThrow(join(dir, "nowhere")), false);
  assert.equal(isFileOrThrow(join(dir, "file", "project.json")), false);
  assert.equal(isFileOrThrow(join(dir, "folder")), false);
  assert.equal(isFileOrThrow(join(dir, "file")), true);
});

test("isFileOrThrow は、権限の無いフォルダの中のファイルを false にせず、EACCES を投げる", () => {
  const dir = tempDir();
  const locked = join(dir, "locked");
  mkdirSync(locked);
  writeFileSync(join(locked, "project.json"), "{}");
  chmodSync(locked, 0o000);
  try {
    assert.throws(() => isFileOrThrow(join(locked, "project.json")), { code: "EACCES" });
  } finally {
    chmodSync(locked, 0o755);
  }
});

test("readProjectConfig は JSON のオブジェクトを返す", () => {
  const dir = tempDir();
  const path = join(dir, "project.json");
  writeFileSync(path, '{"name":"demo","coordinator":{"terminal":"t100"}}\n');
  assert.deepEqual(readProjectConfig(path), { name: "demo", coordinator: { terminal: "t100" } });
});

test("readProjectConfig はオブジェクトでない JSON（配列・null・文字列・数）を拒む", () => {
  const dir = tempDir();
  const path = join(dir, "project.json");
  for (const text of ["[]", "null", '"demo"', "1"]) {
    writeFileSync(path, text);
    assert.throws(() => readProjectConfig(path), { message: `${path} が JSON のオブジェクトではありません` }, text);
  }
});
