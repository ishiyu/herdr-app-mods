// bash の [[:space:]] とそろえた空白だけの判定（src/lib/text.ts）。describe が空の説明を拒む判定と、render-prompt.ts が決まりの
// ファイルの空行を詰める判定が使う。末尾の空白を除く trimEndSpaces は agent/src/claude/input-box.ts が退避の印の行に使い、先頭の空白を除く
// trimStartSpaces は monitor/src/claude-cloud/cloud-watch-config.ts が設定の行と値に使う
import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlank, trimEndSpaces, trimStartSpaces } from "../src/lib/text.ts";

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

test("trimEndSpaces は末尾の bash の [[:space:]] に入る字だけを除き、空白だけなら空にする", () => {
  assert.equal(trimEndSpaces("  draft stashed \u3000\t"), "  draft stashed");
  assert.equal(trimEndSpaces("a\ufeff"), "a\ufeff");
  assert.equal(trimEndSpaces(" \u00a0 "), "");
});

test("trimStartSpaces は先頭の bash の [[:space:]] に入る字だけを除き、空白だけなら空にする", () => {
  assert.equal(trimStartSpaces(" \u3000\tSOURCE=github "), "SOURCE=github ");
  assert.equal(trimStartSpaces("\ufeffa"), "\ufeffa");
  assert.equal(trimStartSpaces(" \u00a0 "), "");
});
