// report と turnStopped（lib/turn-events.ts）が報告の印を置く手順に渡す配線（src/lib/report-mark-steps.ts）。印を置いた後に入力が来て消す経路は
// tests/run.sh から割り込めないので、ここで一時フォルダを thread のフォルダに見立てて確かめる
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markUnlessInput } from "../src/lib/report-mark.ts";
import { doneRemarkSteps, markReportUnlessInput } from "../src/lib/report-mark-steps.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "report-mark-steps-"));
}

const AT = "2026-01-01T00:00:00Z";

// report の手順を、入力が来たかの答えを順に返す形で動かす。seen は inputArrived を呼ぶたびに変わる（report の pendingSeen と同じく、
// 入力が来たと見た時点で決まる値）
function runReport(arrived: boolean[]): { dir: string; unmarked: boolean; labels: number } {
  const dir = tempDir();
  const answers = [...arrived];
  let checks = 0;
  let labels = 0;
  const unmarked = markReportUnlessInput({
    dir,
    status: "blocked",
    at: AT,
    inputArrived: () => {
      checks++;
      return answers.shift() ?? false;
    },
    seen: () => `見た ${checks} 回目`,
    label: () => labels++,
    unlabel: () => {},
  });
  return { dir, unmarked, labels };
}

function unmarkedLines(dir: string): string[] {
  return readFileSync(join(dir, "report-unmarked.log"), "utf8").split("\n").slice(0, -1);
}

test("report: 印を置いた後に入力が来ていたら、印を消し、「置いた後」の行を残して、印を置かなかったと返す", () => {
  const { dir, unmarked, labels } = runReport([false, true]);
  assert.equal(unmarked, true);
  assert.equal(existsSync(join(dir, "report-current")), false);
  const lines = unmarkedLines(dir);
  assert.equal(lines.length, 1);
  assert.match(
    lines[0],
    /^[^\t]+\t1\tblocked の報告の印を置いた後に見て置かなかった: 最後の入力の時点の大きさより後ろに人の入力が無い（見た 2 回目）$/,
  );
  assert.equal(labels, 0);
});

test("report: 置く前に入力が来ていたら、印を置かず、「置く前」の行を残して、印を置かなかったと返す", () => {
  const { dir, unmarked, labels } = runReport([true]);
  assert.equal(unmarked, true);
  assert.equal(existsSync(join(dir, "report-current")), false);
  const lines = unmarkedLines(dir);
  assert.equal(lines.length, 1);
  assert.match(
    lines[0],
    /^[^\t]+\t1\tblocked の報告の印を置く前に見て置かなかった: 最後の入力の時点の大きさより後ろに人の入力が無い（見た 1 回目）$/,
  );
  assert.equal(labels, 0);
});

test("report: 入力が来ていなければ、印とラベルを置き、行を残さず、印を置いたと返す", () => {
  const { dir, unmarked, labels } = runReport([false, false, false]);
  assert.equal(unmarked, false);
  assert.equal(readFileSync(join(dir, "report-current"), "utf8"), `blocked ${AT}\n`);
  assert.equal(existsSync(join(dir, "report-unmarked.log")), false);
  assert.equal(labels, 1);
});

function noop(): void {}

test("turn-stopped-judge: 印を置いた後に、最後の人の入力と違う id の入力が来ていたら、印を消す", () => {
  const dir = tempDir();
  writeFileSync(join(dir, "input-id"), "human-1\n");
  const steps = doneRemarkSteps(dir, AT, "human-1", noop, noop);
  const place = steps.place;
  const outcome = markUnlessInput({
    ...steps,
    // 置いてから確かめるまでの間に入力の hook が動いた形
    place: () => {
      place();
      writeFileSync(join(dir, "input-id"), "human-2\n");
    },
  });
  assert.equal(outcome, "removed");
  assert.equal(existsSync(join(dir, "report-current")), false);
});

test("turn-stopped-judge: input-id が無い・最後の人の入力と同じなら、done の印を置く", () => {
  for (const inputId of [null, "human-1\n"]) {
    const dir = tempDir();
    if (inputId !== null) writeFileSync(join(dir, "input-id"), inputId);
    let labels = 0;
    const outcome = markUnlessInput(doneRemarkSteps(dir, AT, "human-1", () => labels++, noop));
    assert.equal(outcome, "kept", `input-id: ${inputId}`);
    assert.equal(readFileSync(join(dir, "report-current"), "utf8"), `done ${AT}\n`, `input-id: ${inputId}`);
    assert.equal(labels, 1, `input-id: ${inputId}`);
  }
});

test("turn-stopped-judge: 置く前に input-id が最後の人の入力と違えば、何も置かない", () => {
  const dir = tempDir();
  writeFileSync(join(dir, "input-id"), "human-2\n");
  let labels = 0;
  const outcome = markUnlessInput(doneRemarkSteps(dir, AT, "human-1", () => labels++, noop));
  assert.equal(outcome, "input-before");
  assert.equal(existsSync(join(dir, "report-current")), false);
  assert.equal(labels, 0);
});
