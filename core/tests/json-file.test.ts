// JSON のファイルを書き終えてから置き換える関数（src/lib/json-file.ts）。describe を通した書き込みと、書けないときに元の
// project.json を残すことは tests/run.sh の test_describe_* と test_project_json_kept_when_write_fails
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeJsonFile } from "../src/lib/json-file.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "json-file-"));
}

test("jq の出力と同じ 2 字下げに末尾の改行を付けて、元のファイルを置き換え、一時ファイルを残さない", () => {
  const dir = tempDir();
  const path = join(dir, "project.json");
  writeFileSync(path, '{"name":"old"}\n');
  writeJsonFile(path, { name: "demo", coordinator: { terminal: "t100" }, repos: [], empty: {}, description: "説明" });
  assert.equal(
    readFileSync(path, "utf8"),
    '{\n  "name": "demo",\n  "coordinator": {\n    "terminal": "t100"\n  },\n  "repos": [],\n  "empty": {},\n  "description": "説明"\n}\n',
  );
  assert.deepEqual(readdirSync(dir), ["project.json"]);
});

// jq 1.7.1 の出力（printf '{"a":"x\u007fy","b":"\u0001"}' | jq .）と同じ書き方。DEL は jq だけが \u で書く
test("DEL と制御文字を jq と同じく \\u で書く", () => {
  const dir = tempDir();
  const path = join(dir, "project.json");
  writeJsonFile(path, { a: "x\x7fy", b: "\x01" });
  assert.equal(readFileSync(path, "utf8"), '{\n  "a": "x\\u007fy",\n  "b": "\\u0001"\n}\n');
});

// 置き換え（rename）だけが失敗する形。置き換える先がフォルダだと rename は失敗する
test("置き換えられなければ投げ、元のものを残し、書いた一時ファイルを消す", () => {
  const dir = tempDir();
  const path = join(dir, "project.json");
  mkdirSync(path);
  writeFileSync(join(path, "kept"), "");
  assert.throws(() => writeJsonFile(path, { name: "demo" }));
  assert.deepEqual(readdirSync(dir), ["project.json"]);
  assert.deepEqual(readdirSync(path), ["kept"]);
});

test("一時ファイルを書けなければ投げ、何も作らない", () => {
  const dir = tempDir();
  assert.throws(() => writeJsonFile(join(dir, "nowhere", "project.json"), { name: "demo" }), { code: "ENOENT" });
  assert.deepEqual(readdirSync(dir), []);
});
