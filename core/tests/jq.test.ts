// jq で読んでいた値の読み方（src/lib/jq.ts）。報告・hook・host の層が bash の版と同じ文字を出すのに使う
import { test } from "node:test";
import assert from "node:assert/strict";
import { jqField, jqRaw, jqRawOrEmpty } from "../src/lib/jq.ts";

test("jqField は null・無い欄からは null、オブジェクトでない値の欄は jq と同じく投げる", () => {
  assert.equal(jqField({ a: 1 }, "a"), 1);
  assert.equal(jqField({ a: 1 }, "b"), null);
  assert.equal(jqField(null, "a"), null);
  assert.equal(jqField(undefined, "a"), null);
  assert.throws(() => jqField("文字列", "a"));
  assert.throws(() => jqField([1], "a"));
});

test("jqRaw は jq -r の 1 行と同じ文字、jqRawOrEmpty は // empty と同じく null・false・無い値を空にする", () => {
  assert.equal(jqRaw("t1"), "t1");
  assert.equal(jqRaw(null), "null");
  assert.equal(jqRaw(undefined), "null");
  assert.equal(jqRaw(5), "5");
  assert.equal(jqRaw(false), "false");
  assert.equal(jqRawOrEmpty(false), "");
  assert.equal(jqRawOrEmpty(null), "");
  assert.equal(jqRawOrEmpty(""), "");
  assert.equal(jqRawOrEmpty(0), "0");
  assert.equal(jqRawOrEmpty("x"), "x");
});
