// 子を起動して打ち切りの秒数まで待つ処理（src/claude/spawn-with-timeout.ts）。次の一手の claude -p（src/claude/headless.ts）が使う。
// 偽の claude を通した使われ方は core/tests/run.sh の test_next_actions_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnWithTimeout } from "../src/claude/spawn-with-timeout.ts";

const MODULE = fileURLToPath(new URL("../src/claude/spawn-with-timeout.ts", import.meta.url));

async function waitForFile(path: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (existsSync(path)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return existsSync(path);
}

test("秒数を過ぎたら子に SIGTERM を送って timedOut を返す", { timeout: 15_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "spawn-with-timeout-"));
  const mark = join(dir, "mark");
  const script = join(dir, "hang.ts");
  // SIGTERM を受けたら印を書いて終わる。受けなければ止まらない（送り損ねたときに残らないよう 10 秒で自分で終わる）
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(mark)}, "TERM"); process.exit(0); });
setInterval(() => {}, 1000);
setTimeout(() => process.exit(1), 10_000);
`,
  );
  // 子が SIGTERM の処理を登録し終える前に送ると印を書かずに死ぬので、混んだ CI の起動の遅れ（手元の約 30 ミリ秒の数十倍）でも
  // 間に合う秒数にする
  const result = await spawnWithTimeout(process.execPath, [script], { cwd: dir, env: process.env, timeoutSec: 2 });
  assert.deepEqual(result, { timedOut: true });
  assert.ok(await waitForFile(mark, 5_000), "子が SIGTERM を受けていない");
  assert.equal(readFileSync(mark, "utf8"), "TERM");
});

test("秒数の内に終わったら終了コードと stdout を返す", async () => {
  const result = await spawnWithTimeout("sh", ["-c", "printf out; exit 3"], { cwd: tmpdir(), env: process.env, timeoutSec: 30 });
  assert.deepEqual(result, { timedOut: false, code: 3, stdout: "out" });
});

test("シグナルで止まったら 128 + シグナルの番号を終了コードにする", async () => {
  const result = await spawnWithTimeout("sh", ["-c", "kill -TERM $$"], { cwd: tmpdir(), env: process.env, timeoutSec: 30 });
  assert.deepEqual(result, { timedOut: false, code: 143, stdout: "" });
});

test("子が終わったら timer を残さず、呼び出し元のプロセスが秒数を待たずに終わる", { timeout: 20_000 }, () => {
  const code = `import { spawnWithTimeout } from ${JSON.stringify(MODULE)};
console.log(JSON.stringify(await spawnWithTimeout("true", [], { cwd: "/", env: process.env, timeoutSec: 30 })));
`;
  const started = Date.now();
  // timer が残ると 30 秒終わらないので、15 秒で止めて落とす
  const ran = spawnSync(process.execPath, ["-e", code], { encoding: "utf8", timeout: 15_000 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 10_000, `${elapsed} ミリ秒かかった`);
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), { timedOut: false, code: 0, stdout: "" });
});

test("起動できなければ reject する", async () => {
  await assert.rejects(
    spawnWithTimeout("local-projects-no-such-command", [], { cwd: tmpdir(), env: process.env, timeoutSec: 30 }),
    { code: "ENOENT" },
  );
});
