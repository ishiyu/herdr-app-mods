// thread の agent から届く「入力が届いた」「ターンが終わった」（src/lib/turn-events.ts）。host の terminal の写しのラベルを変える段と、
// Claude Code の hook の入口を通した効き方は tests/run.sh の test_prompt_hook_*・test_stop_hook_*。ここでは host に届く前の分かれ方を、
// 一時フォルダを thread のフォルダに見立てて確かめる（HC_TERMINAL_ID を外し、host に届いたら hostSelf が null を返す形にする）
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inputReceived, turnStopped, type TurnJudgement } from "../src/lib/turn-events.ts";

const saved = process.env.HC_TERMINAL_ID;
let dir = "";
let errors: string[] = [];
const originalError = console.error;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "turn-events-"));
  delete process.env.HC_TERMINAL_ID;
  errors = [];
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
});

afterEach(() => {
  console.error = originalError;
  if (saved === undefined) delete process.env.HC_TERMINAL_ID;
  else process.env.HC_TERMINAL_ID = saved;
});

const DONE = JSON.stringify({ status: "done", at: "2026-01-01T00:00:00Z" });

// 呼ばれた回数を数え、決めた判定を返す judge
function judgeReturning(judgement: TurnJudgement): { judge: () => TurnJudgement; calls: () => number } {
  let calls = 0;
  return {
    judge: () => {
      calls++;
      return judgement;
    },
    calls: () => calls,
  };
}

test("turnStopped は、報告の印がある・status.json が無い・done でないターンでは judge を呼ばずに 0 を返す", () => {
  const counted = judgeReturning({ kind: "reply-only", inputId: "id-1" });
  writeFileSync(`${dir}/report-current`, "done 2026-01-01T00:00:00Z\n");
  writeFileSync(`${dir}/status.json`, DONE);
  assert.equal(turnStopped({ dir, judge: counted.judge }), 0);
  writeFileSync(`${dir}/report-current`, "");
  assert.equal(turnStopped({ dir: join(dir, "no-status"), judge: counted.judge }), 0);
  writeFileSync(`${dir}/status.json`, JSON.stringify({ status: "needs-you", at: "2026-01-01T00:00:00Z" }));
  assert.equal(turnStopped({ dir, judge: counted.judge }), 0);
  assert.equal(counted.calls(), 0);
  assert.deepEqual(errors, []);
});

test("turnStopped は、done の後のターンで judge を 1 回呼び、not-reply-only なら 0、failed なら理由を出して 1、投げたら投げたまま", () => {
  writeFileSync(`${dir}/status.json`, DONE);
  const notReplyOnly = judgeReturning({ kind: "not-reply-only" });
  assert.equal(turnStopped({ dir, judge: notReplyOnly.judge }), 0);
  assert.equal(notReplyOnly.calls(), 1);
  assert.deepEqual(errors, []);
  const failed = judgeReturning({ kind: "failed", reason: "会話の記録を読めない" });
  assert.equal(turnStopped({ dir, judge: failed.judge }), 1);
  assert.deepEqual(errors, ["会話の記録を読めない"]);
  assert.throws(
    () =>
      turnStopped({
        dir,
        judge: () => {
          throw new Error("記録が壊れている");
        },
      }),
    { message: "記録が壊れている" },
  );
  assert.equal(existsSync(`${dir}/report-current`), false);
});

test("turnStopped は、読めない status.json を done でないとみなさずに投げる", () => {
  writeFileSync(`${dir}/status.json`, "{");
  assert.throws(() => turnStopped({ dir, judge: judgeReturning({ kind: "not-reply-only" }).judge }), /status\.json を JSON として読めません/);
});

test("inputReceived は、入力の id と位置を書いてから報告の印を消し、位置が null なら前の入力の位置を残さない", () => {
  writeFileSync(`${dir}/report-current`, "done 2026-01-01T00:00:00Z\n");
  writeFileSync(`${dir}/input-transcript-size`, "10\n");
  // host の terminal が無いので、ラベルの段で 1 を返す（印は消した後）
  assert.equal(inputReceived({ dir, inputId: "id-1", position: null }), 1);
  assert.equal(readFileSync(`${dir}/input-id`, "utf8"), "id-1\n");
  assert.equal(existsSync(`${dir}/input-transcript-size`), false);
  assert.equal(existsSync(`${dir}/report-current`), false);
  assert.equal(inputReceived({ dir, inputId: "id-2", position: 42 }), 1);
  assert.equal(readFileSync(`${dir}/input-id`, "utf8"), "id-2\n");
  assert.equal(readFileSync(`${dir}/input-transcript-size`, "utf8"), "42\n");
  // 位置が 0（新しい会話の最初の入力）は、測れない（null）と分けて書く
  assert.equal(inputReceived({ dir, inputId: "id-3", position: 0 }), 1);
  assert.equal(readFileSync(`${dir}/input-transcript-size`, "utf8"), "0\n");
});
