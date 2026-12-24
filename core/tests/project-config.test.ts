// project.json を読む関数（src/lib/project-config.ts）。describe・umbrella・connectors を通した振る舞いは tests/run.sh の
// test_describe_*・test_umbrella_*・test_connectors_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFile, readProjectConfig } from "../src/lib/project-config.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "project-config-"));
}

test("isFile は bash の [[ -f ]] と同じく、無いもの・途中がファイルのもの・フォルダを false、ファイルを true にする", () => {
  const dir = tempDir();
  writeFileSync(join(dir, "file"), "{}");
  mkdirSync(join(dir, "folder"));
  assert.equal(isFile(join(dir, "nowhere")), false);
  assert.equal(isFile(join(dir, "file", "project.json")), false);
  assert.equal(isFile(join(dir, "folder")), false);
  assert.equal(isFile(join(dir, "file")), true);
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
