// 見張りが送れた知らせの記録 notices.jsonl（src/lib/notices.ts）。pr-watch・cloud-notice が送れたときだけ足すことは tests/run.sh の
// test_pr_watch_*・test_cloud_notice_* で確かめる
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendNotices, parseNotices } from "../src/lib/notices.ts";

test("足した順に 1 件 1 行で残り、改行を含む知らせも 1 行に収まる。読み直すと同じ中身になる", () => {
  const dir = mkdtempSync(join(tmpdir(), "notices-"));
  assert.equal(appendNotices(dir, "pr", ["PR #1 が merge queue に入った", "片付けた:\n2 行目"], new Date("2026-12-24T01:02:03.456Z")), true);
  assert.equal(appendNotices(dir, "cloud", ["実装 #2 が着手した"], new Date("2026-12-24T01:05:00Z")), true);
  const text = readFileSync(join(dir, "notices.jsonl"), "utf8");
  assert.deepEqual(text.split("\n"), [
    '{"at":"2026-12-24T01:02:03Z","kind":"pr","text":"PR #1 が merge queue に入った"}',
    '{"at":"2026-12-24T01:02:03Z","kind":"pr","text":"片付けた:\\n2 行目"}',
    '{"at":"2026-12-24T01:05:00Z","kind":"cloud","text":"実装 #2 が着手した"}',
    "",
  ]);
  assert.deepEqual(parseNotices(text), [
    { at: new Date("2026-12-24T01:02:03Z"), kind: "pr", text: "PR #1 が merge queue に入った" },
    { at: new Date("2026-12-24T01:02:03Z"), kind: "pr", text: "片付けた:\n2 行目" },
    { at: new Date("2026-12-24T01:05:00Z"), kind: "cloud", text: "実装 #2 が着手した" },
  ]);
});

test("足せない場所でも投げずに false を返す（送れた知らせの扱いを呼び出し側で変えさせない）", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "notices-")), "無いフォルダ");
  assert.equal(appendNotices(dir, "pr", ["PR #1 が close された"], new Date()), false);
});

test("JSON でない・欄が欠けた・時刻の形が違う行は、何行目かを添えて投げる。空行は飛ばす", () => {
  const good = '{"at":"2026-12-24T01:00:00Z","kind":"pr","text":"a"}';
  assert.deepEqual(parseNotices(`${good}\n\n`).length, 1);
  assert.throws(() => parseNotices(`${good}\n{書きかけ\n`), { message: "notices.jsonl の 2 行目を読めません" });
  assert.throws(() => parseNotices(`${good}\n${good}\n{"at":"2026-12-24T01:00:00Z","kind":"mail","text":"a"}\n`), {
    message: "notices.jsonl の 3 行目を読めません",
  });
  assert.throws(() => parseNotices('{"at":"2026-12-24 01:00","kind":"pr","text":"a"}\n'), { message: "notices.jsonl の 1 行目を読めません" });
  assert.throws(() => parseNotices('{"at":"2026-12-24T01:00:00Z","kind":"pr"}\n'), { message: "notices.jsonl の 1 行目を読めません" });
  assert.throws(() => parseNotices("null\n"), { message: "notices.jsonl の 1 行目を読めません" });
});
