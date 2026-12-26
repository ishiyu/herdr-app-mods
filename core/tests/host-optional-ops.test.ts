// 中核の host.ts の、任意の操作（hostOpenList・hostOpenOverview・hostHide・hostPlace・hostPlaceMissing）を持たない host のときの振る舞い。host.ts は repo の直下の
// host/hosts.json から実装を読み込む（いまの先頭は両方を持つ hc 版）ので、使い捨てのフォルダに host.ts・registry.ts・
// project-config.ts の写しと、操作を持たない偽の host を登録した host/hosts.json を置き、子のプロセスで写しの host.ts を呼ぶ
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LIB = fileURLToPath(new URL("../src/lib/", import.meta.url));

function callInFakeRepo(call: string): { result: unknown; stderr: string } {
  const repo = mkdtempSync(join(tmpdir(), "host-optional-"));
  mkdirSync(join(repo, "core/src/lib"), { recursive: true });
  mkdirSync(join(repo, "host/src/fake"), { recursive: true });
  for (const name of ["host.ts", "registry.ts", "project-config.ts"]) copyFileSync(join(LIB, name), join(repo, "core/src/lib", name));
  writeFileSync(join(repo, "host/src/fake/host.ts"), 'export default { HOST_SESSION_LABEL: "s", detect: () => false, hostName: () => "fake" };\n');
  writeFileSync(join(repo, "host/hosts.json"), JSON.stringify([{ name: "fake", module: "src/fake/host.ts" }]));
  const out = join(repo, "result");
  writeFileSync(
    join(repo, "call.ts"),
    `import { writeFileSync } from "node:fs";\nimport { hostHide, hostOpenList, hostOpenOverview, hostPlace, hostPlaceMissing } from ${JSON.stringify(join(repo, "core/src/lib/host.ts"))};\n` +
      `writeFileSync(${JSON.stringify(out)}, JSON.stringify(${call}));\n`,
  );
  const child = spawnSync(process.execPath, [join(repo, "call.ts")], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  return { result: JSON.parse(readFileSync(out, "utf8")), stderr: child.stderr };
}

test("hostOpenList は host が一覧を開く操作を持たなければ、host の名前つきの理由を出して null（一覧は開かなかった扱い）", () => {
  const { result, stderr } = callInFakeRepo('hostOpenList("/proj", "t100", "pOLD")');
  assert.equal(result, null);
  assert.equal(stderr, "この host（fake）では thread の一覧を開きません\n");
});

test("hostOpenOverview は host が進み具合を開く操作を持たなければ、理由と取り直した結果の場所を出して 0", () => {
  const { result, stderr } = callInFakeRepo('hostOpenOverview("/proj", "demo")');
  assert.equal(result, 0);
  assert.equal(stderr, "この host（fake）では進み具合のタブを開きません（取り直した結果は /proj/umbrella/status.json）\n");
});

test("hostHide は host が画面を隠す操作を持たなければ、host の名前つきの理由を出して終了コード 1 の失敗を返す", () => {
  const { result, stderr } = callInFakeRepo('hostHide("t100")');
  assert.deepEqual(result, { ok: false, code: 1 });
  assert.equal(stderr, "この host（fake）では thread の画面を隠しません\n");
});

test("hostPlace は host が場所を返す操作を持たなければ null", () => {
  const { result, stderr } = callInFakeRepo("hostPlace()");
  assert.equal(result, null);
  assert.equal(stderr, "");
});

test("hostPlaceMissing は host が場所の有無を確かめる操作を持たなければ null", () => {
  const { result, stderr } = callInFakeRepo("hostPlaceMissing()");
  assert.equal(result, null);
  assert.equal(stderr, "");
});
