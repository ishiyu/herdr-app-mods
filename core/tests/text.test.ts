// bash の [[:space:]] とそろえた空白だけの判定（src/lib/text.ts）。describe が空の説明を拒む判定と、render-prompt.ts が決まりの
// ファイルの空行を詰める判定が使う
import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlank } from "../src/lib/text.ts";

test("空と、bash の [[:space:]] に入る字（全角の空白を含む）だけの文字列は空白だけ", () => {
  for (const text of ["", " ", "\t\n\v\f\r", "\u3000", " \u3000 ", "\u00a0", "\u2028"]) {
    assert.equal(isBlank(text), true, JSON.stringify(text));
  }
});

test("空白でない字が 1 字でもあれば空白だけではない。U+FEFF は macOS の bash の [[:space:]] に入らない", () => {
  for (const text of ["a", " a ", "\u3000説明", "\ufeff"]) {
    assert.equal(isBlank(text), false, JSON.stringify(text));
  }
});
