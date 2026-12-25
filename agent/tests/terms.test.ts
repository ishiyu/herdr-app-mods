// prompt と中核の文に差し込む Claude Code の語（agent/src/claude/terms.ts）。描いた文の全体は core/tests/render-prompt.test.mjs と
// core/tests/run.sh の雛形を読むテストが見る
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { summaryHeadless } from "../src/claude/headless.ts";
import { threadModels, lightThreadModel } from "../src/claude/launch.ts";
import { terms } from "../src/claude/terms.ts";

const PLUGIN_NAME: string = JSON.parse(
  readFileSync(fileURLToPath(new URL("../src/claude/commands-plugin/.claude-plugin/plugin.json", import.meta.url)), "utf8"),
).name;

test("command の名前と user が打つ形は、command の plugin の名前（plugin.json の name）の名前空間にある", () => {
  assert.equal(PLUGIN_NAME, "pj");
  assert.equal(terms.command("clear"), `${PLUGIN_NAME}:clear`);
  assert.equal(terms.typedCommand("umbrella"), `/${PLUGIN_NAME}:umbrella`);
  assert.equal(terms.typedCommandNote("umbrella …"), `（\`${PLUGIN_NAME}:\` を省いた \`/umbrella …\` は command にならない）`);
});

test("model の名前は起動の引数・画面なしの要約の操作と同じ定数から作る", () => {
  assert.equal(terms.threadModel, threadModels()[0]);
  assert.equal(terms.lightThreadModel, lightThreadModel());
  assert.equal(terms.summaryModel, summaryHeadless.model);
  assert.deepEqual([terms.threadModel, terms.lightThreadModel, terms.summaryModel], ["opus", "sonnet", "haiku"]);
});
