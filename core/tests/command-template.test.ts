// coordinator の command の雛形を説明・引数の例・本文に分ける（lib/command-template.ts）。分けた値を agent の実装が書き出した
// バイト列は agent/tests/project-files.test.ts が見る
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitCommandTemplate } from "../src/lib/command-template.ts";

test("引数の例が無い雛形は、説明と本文に分け、引数の例を null にする", () => {
  assert.deepEqual(splitCommandTemplate("---\ndescription: 片付ける（coordinator 用）\n---\n\n本文\n\n続き\n", "merged.md"), {
    description: "片付ける（coordinator 用）",
    argumentHint: null,
    text: "本文\n\n続き\n",
  });
});

test("引数の例は \" で始まれば JSON の文字列として読み、そうでなければそのまま取る", () => {
  assert.deepEqual(splitCommandTemplate('---\ndescription: 数える\nargument-hint: "[日数（既定 14）]"\n---\n\n本文\n', "count.md"), {
    description: "数える",
    argumentHint: "[日数（既定 14）]",
    text: "本文\n",
  });
  assert.equal(splitCommandTemplate("---\ndescription: 数える\nargument-hint: <日数>\n---\n\n本文\n", "count.md").argumentHint, "<日数>");
});

test("形の崩れた雛形は、雛形の名前を添えて投げる", () => {
  const broken: [string, string][] = [
    ["本文だけ\n", "先頭が --- の行ではない"],
    ["---\ndescription: 説明\n\n本文\n", "閉じの --- の行が無い"],
    ["---\ndescription: 説明\n---\n本文\n", "閉じの --- の後に空行が無い"],
    ["---\ndescription: 説明\nmodel: haiku\n---\n\n本文\n", "知らない行か、重なった行がある: model: haiku"],
    ["---\ndescription: 説明\ndescription: 二つ目\n---\n\n本文\n", "知らない行か、重なった行がある: description: 二つ目"],
    ["---\nargument-hint: x\n---\n\n本文\n", "description の行が無い"],
    ['---\ndescription: 説明\nargument-hint: "閉じていない\n---\n\n本文\n', "argument-hint の値を JSON の文字列として読めない"],
  ];
  for (const [rendered, reason] of broken) {
    assert.throws(
      () => splitCommandTemplate(rendered, "broken.md"),
      (e: Error) => e.message.startsWith(`command の雛形 broken.md の front matter の形が違います: ${reason}`),
      reason,
    );
  }
});
