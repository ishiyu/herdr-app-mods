// 報告の印と入力の hook が残すファイルの読み書き（src/lib/report-mark.ts）。印を置く手順（markUnlessInput）の、確かめてから置くまでの
// 間に入力が来た場合はここで確かめる（report・turn-stopped-judge は bun で動き、tests/run.sh から印の置き換えの途中に割り込めない）。
// ラベルを付ける間に入力が来た場合と、コマンドを通した印の置き方は tests/run.sh の test_report_*・test_stop_hook_*・test_prompt_hook_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendKeptLine,
  clearCurrentReport,
  currentReportOf,
  markUnlessInput,
  setCurrentReport,
  writeLine,
} from "../src/lib/report-mark.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "report-mark-"));
}

// 印を置く手順を、入力が来たかの答えを順に返す形で動かし、呼ばれた段の並びと結果を返す
function runSteps(arrived: boolean[]): { outcome: string; steps: string[] } {
  const steps: string[] = [];
  const answers = [...arrived];
  const outcome = markUnlessInput({
    inputArrived: () => {
      steps.push("check");
      return answers.shift() ?? false;
    },
    place: () => steps.push("place"),
    unplace: () => steps.push("unplace"),
    label: () => steps.push("label"),
    unlabel: () => steps.push("unlabel"),
  });
  return { outcome, steps };
}

test("入力が来ていなければ印とラベルを置く", () => {
  assert.deepEqual(runSteps([false, false, false]), { outcome: "kept", steps: ["check", "place", "check", "label", "check"] });
});

test("置く前に入力が来ていれば、印もラベルも置かない", () => {
  assert.deepEqual(runSteps([true]), { outcome: "input-before", steps: ["check"] });
});

test("確かめてから印を置くまでの間に入力が来たら、置いた後に確かめて印を消し、ラベルは付けない", () => {
  assert.deepEqual(runSteps([false, true]), { outcome: "removed", steps: ["check", "place", "check", "unplace"] });
});

test("ラベルを付ける間に入力が来たら、ラベルだけを消す（印は入力の hook が消す）", () => {
  assert.deepEqual(runSteps([false, false, true]), { outcome: "kept", steps: ["check", "place", "check", "label", "check", "unlabel"] });
});

test("報告の印を置く・読む・消す。中身は「<status> <時刻>」の 1 行で、無ければ空", () => {
  const dir = tempDir();
  assert.equal(currentReportOf(dir), "");
  setCurrentReport(dir, "done", "2026-01-01T00:00:00Z");
  assert.equal(readFileSync(join(dir, "report-current"), "utf8"), "done 2026-01-01T00:00:00Z\n");
  assert.equal(currentReportOf(dir), "done 2026-01-01T00:00:00Z");
  clearCurrentReport(dir);
  assert.equal(existsSync(join(dir, "report-current")), false);
  // 無い印を消しても失敗しない
  clearCurrentReport(dir);
  // 印の場所がフォルダなら（rm -f と同じく）消せずに失敗する
  mkdirSync(join(dir, "report-current"));
  assert.throws(() => clearCurrentReport(dir));
  assert.equal(currentReportOf(dir), "");
});

test("writeLine は書き終えてから置き換え、置き換えられなければ元のファイルを残して一時ファイルを消す", () => {
  const dir = tempDir();
  const file = join(dir, "input-id");
  writeLine(file, "id:1");
  assert.equal(readFileSync(file, "utf8"), "id:1\n");
  const blocked = join(dir, "blocked");
  mkdirSync(join(blocked, "x"), { recursive: true });
  assert.throws(() => writeLine(blocked, "id:2"));
  assert.deepEqual(readdirSync(dir).sort(), ["blocked", "input-id"]);
});

test("appendKeptLine は時刻・終了コード・理由の 1 行を足し、直近の件数だけを持つ。理由の改行とタブは空白にする", () => {
  const dir = tempDir();
  const log = join(dir, "report-unmarked.log");
  writeFileSync(log, `${Array.from({ length: 5 }, (_, i) => `前 ${i + 1}`).join("\n")}\n`);
  appendKeptLine(log, 3, 1, "理由\nの\t続き");
  const lines = readFileSync(log, "utf8").split("\n");
  assert.deepEqual(lines.slice(0, 2), ["前 4", "前 5"]);
  assert.match(lines[2], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}\t1\t理由 の 続き$/);
  assert.equal(lines[3], "");
  assert.equal(lines.length, 4);
  // 無いファイルには 1 行だけを書く
  appendKeptLine(join(dir, "new.log"), 50, 2, "初めて");
  assert.match(readFileSync(join(dir, "new.log"), "utf8"), /^\S+\t2\t初めて\n$/);
});
