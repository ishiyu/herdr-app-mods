// 登録ファイルから中核の外の実装を読み込む部品（src/lib/registry.ts）。host のほかの登録ファイル（agent・monitor）でも
// 使えるよう、使い捨てのフォルダの登録ファイルを repo の直下からの相対のパスで渡して確かめる。
// host/hosts.json の hc 版を通した読み込みは tests/run.sh（偽の hc）で確かめる
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEachRegistered, loadRegistered, registeredEntries } from "../src/lib/registry.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

// 使い捨てのフォルダに登録ファイル（entries をそのまま書く）と、それぞれ違う値を default で export する 2 つの module を置き、
// 登録ファイルの repo の直下からの相対のパスを返す
function registry(entries: unknown): { registry: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  mkdirSync(join(dir, "src/a"), { recursive: true });
  mkdirSync(join(dir, "src/b"), { recursive: true });
  writeFileSync(join(dir, "src/a/impl.ts"), 'export default { name: "a" };\n');
  writeFileSync(join(dir, "src/b/impl.ts"), 'export default { name: "b" };\n');
  writeFileSync(join(dir, "src/no-default.ts"), "export const name = 'none';\n");
  writeFileSync(join(dir, "things.json"), JSON.stringify(entries));
  return { registry: relative(REPO_ROOT, join(dir, "things.json")), dir };
}

const TWO = [
  { name: "a", module: "src/a/impl.ts" },
  { name: "b", module: "src/b/impl.ts" },
];

test("名前を省けば先頭の実装、名前を渡せばその実装の default の export を返す", () => {
  const { registry: path } = registry(TWO);
  assert.deepEqual(loadRegistered(path), { name: "a" });
  assert.deepEqual(loadRegistered(path, "b"), { name: "b" });
  assert.deepEqual(loadRegistered(path, "a"), { name: "a" });
});

test("登録の並びは、登録ファイルのフォルダからの module を絶対パスにして順に返す", () => {
  const { registry: path, dir } = registry(TWO);
  assert.deepEqual(registeredEntries(path), [
    { name: "a", module: join(dir, "src/a/impl.ts") },
    { name: "b", module: join(dir, "src/b/impl.ts") },
  ]);
});

test("見つからない名前は、ほかの実装に倒さずに登録ファイルのパスと名前を入れて投げる", () => {
  const { registry: path, dir } = registry(TWO);
  assert.throws(() => loadRegistered(path, "c"), { message: `登録ファイル ${join(dir, "things.json")} に c がありません` });
});

test("全部を読むときは、登録の順に名前と default の export を組にして返す", () => {
  const { registry: path } = registry([...TWO].reverse());
  assert.deepEqual(loadEachRegistered(path), [
    { name: "b", impl: { name: "b" } },
    { name: "a", impl: { name: "a" } },
  ]);
});

test("全部を読むときは、読み込みで投げる実装・default の export の無い実装を名前と理由にし、残りの実装は読む", () => {
  const { registry: path, dir } = registry([
    { name: "broken", module: "src/broken.ts" },
    { name: "a", module: "src/a/impl.ts" },
    { name: "n", module: "src/no-default.ts" },
    { name: "b", module: "src/b/impl.ts" },
  ]);
  writeFileSync(join(dir, "src/broken.ts"), 'throw new Error("壊れた部品");\n');
  assert.deepEqual(loadEachRegistered(path), [
    { name: "broken", error: "壊れた部品" },
    { name: "a", impl: { name: "a" } },
    { name: "n", error: `登録ファイル ${join(dir, "things.json")} の n（${join(dir, "src/no-default.ts")}）に default の export がありません` },
    { name: "b", impl: { name: "b" } },
  ]);
});

test("全部を読むときも、登録ファイルそのものの誤りは実装ごとに分けず、登録ファイルのパスと理由を入れて投げる", () => {
  const cases: [unknown, RegExp][] = [
    [{ name: "a", module: "src/a/impl.ts" }, /が配列ではありません$/],
    [[], /に実装が 1 つもありません$/],
    [[{ name: "a", module: "src/a/impl.ts" }, { name: "x", module: 1 }], /の x の module が文字列ではありません$/],
  ];
  for (const [entries, reason] of cases) {
    const { registry: path, dir } = registry(entries);
    assert.throws(
      () => loadEachRegistered(path),
      (e: Error) => e.message.startsWith(`登録ファイル ${join(dir, "things.json")} `) && reason.test(e.message),
      JSON.stringify(entries),
    );
  }
  const { registry: path, dir } = registry(TWO);
  writeFileSync(join(dir, "things.json"), "[{");
  assert.throws(() => loadEachRegistered(path), (e: Error) => e.message.startsWith(`登録ファイル ${join(dir, "things.json")} を読めません: `));
});

test("登録ファイルが読めない・配列でない・空・module が文字列でない・default の export が無いときは、登録ファイルのパスと理由を入れて投げる", () => {
  const cases: [unknown, RegExp][] = [
    [{ name: "a", module: "src/a/impl.ts" }, /が配列ではありません$/],
    [[], /に実装が 1 つもありません$/],
    [[{ name: "a", module: 1 }], /の a の module が文字列ではありません$/],
    [[{ module: "src/a/impl.ts" }], /の 0 番目の name が文字列ではありません$/],
    [[{ name: "n", module: "src/no-default.ts" }], /の n（.*\/src\/no-default\.ts）に default の export がありません$/],
  ];
  for (const [entries, reason] of cases) {
    const { registry: path, dir } = registry(entries);
    assert.throws(
      () => loadRegistered(path),
      (e: Error) => e.message.startsWith(`登録ファイル ${join(dir, "things.json")} `) && reason.test(e.message),
      JSON.stringify(entries),
    );
  }
  const { registry: path, dir } = registry(TWO);
  writeFileSync(join(dir, "things.json"), "[{");
  assert.throws(() => loadRegistered(path), (e: Error) => e.message.startsWith(`登録ファイル ${join(dir, "things.json")} を読めません: `));
  assert.throws(() => loadRegistered(relative(REPO_ROOT, join(dir, "missing.json"))), (e: Error) => e.message.includes("missing.json を読めません: "));
});

test("中核の host の登録ファイルは、先頭の実装が読める", () => {
  const entries = registeredEntries("host/hosts.json");
  assert.ok(entries.length > 0);
  const driver = loadRegistered<{ hostSelf: unknown }>("host/hosts.json");
  assert.equal(typeof driver.hostSelf, "function");
});

test("中核の agent の登録ファイルは、先頭の実装が読める", () => {
  const entries = registeredEntries("agent/agents.json");
  assert.ok(entries.length > 0);
  const driver = loadRegistered<{ isAgentWith: unknown }>("agent/agents.json");
  assert.equal(typeof driver.isAgentWith, "function");
});
