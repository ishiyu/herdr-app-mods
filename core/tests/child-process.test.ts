// spawnSync の失敗の理由の文（src/lib/child-process.ts の spawnFailure）。結果の形は bun の spawnSync の実物から取る。
// bin/next-actions・bin/umbrella の文に添わることは tests/run.sh の test_next_actions_fails_when_devflow_is_not_found・
// test_umbrella_keeps_messages_and_format_of_bash_version
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { CHILD_MAX_BUFFER, spawnFailure } from "../src/lib/child-process.ts";

test("成功なら null", () => {
  assert.equal(spawnFailure(spawnSync("sh", ["-c", "exit 0"], { encoding: "utf8" })), null);
});

test("0 以外で終わったら終了コード", () => {
  assert.equal(spawnFailure(spawnSync("sh", ["-c", "exit 3"], { encoding: "utf8" })), "終了コード 3");
});

test("シグナルで止まったらシグナルの名前", () => {
  assert.equal(spawnFailure(spawnSync("sh", ["-c", "kill -TERM $$"], { encoding: "utf8" })), "シグナル SIGTERM で止まりました");
});

test("起動できなければ error の code と message", () => {
  const result = spawnSync("local-projects-no-such-command", [], { encoding: "utf8" });
  assert.equal(spawnFailure(result), `ENOENT: ${result.error?.message}`);
});

test("出力が上限を超えたら、子の終了コードやシグナルより error の ENOBUFS を出す", () => {
  // 子が先に終わる大きさ（bun は status 0 のまま error を立てる）と、子が書いている途中で止められる大きさ（終了コードかシグナルが立つ）
  for (const bytes of [5000, 3_000_000]) {
    const result = spawnSync("head", ["-c", String(bytes), "/dev/zero"], { encoding: "utf8", maxBuffer: 1000 });
    assert.match(spawnFailure(result) ?? "", /^ENOBUFS: /, `${bytes} バイト`);
  }
});

test("CHILD_MAX_BUFFER なら、既定の上限（1 MiB）を超える出力を全部受ける", () => {
  const bytes = 3_000_000;
  const result = spawnSync("head", ["-c", String(bytes), "/dev/zero"], { encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER });
  assert.equal(spawnFailure(result), null);
  assert.equal(result.stdout.length, bytes);
});
