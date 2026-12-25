// 送り手の印（src/lib/sender-mark.ts）。受け手は from の terminal を記録と照合するので、hc が包んでいたときと同じ形で包むこと
import { test } from "node:test";
import assert from "node:assert/strict";
import { signedBy } from "../src/lib/sender-mark.ts";

test("signedBy は本文を送り手の terminal の <hc from> で包み、本文は変えない（改行もそのまま）", () => {
  assert.equal(signedBy("t900", "[thread t001 done] 要約"), '<hc from="t900">[thread t001 done] 要約</hc>');
  assert.equal(signedBy("t100", "1 行目\n2 行目"), '<hc from="t100">1 行目\n2 行目</hc>');
});
