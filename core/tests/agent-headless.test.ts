// 中核の agent.ts の、画面なしで 1 回動かす操作（要約・次の一手）を頼む agent の選び方と、操作を持たない agent のときの振る舞い。
// agent.ts は repo の直下の agent/agents.json を読む（いまは両方の操作を持つ claude だけ）ので、使い捨てのフォルダに agent.ts・
// registry.ts・project-config.ts の写しと、操作を持たない偽の agent（先頭）と持つ偽の agent（2 番目）を登録した agent/agents.json を
// 置き、子のプロセスで写しの agent.ts を呼ぶ。Claude Code の実装が渡す claude -p の引数は core/tests/run.sh の
// test_cleanup_*summar*・test_next_actions_* が見る
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LIB = fileURLToPath(new URL("../src/lib/", import.meta.url));

// 持つ偽の agent は、受けた要求をそのまま結果に入れて返す（要約は text に JSON の文で、次の一手は structured に）
const HEADLESS_AGENT = `export default {
  summaryHeadless: { model: "m-summary", run: async (o) => ({ ok: true, text: JSON.stringify(o), elapsedSec: 7, costUsd: 0.25 }) },
  nextActionsHeadless: { model: "m-next", run: async (o) => ({ ok: true, structured: o, costUsd: null }) },
};
`;

const SUMMARY_REQUEST = { cwd: "/w", input: "入力", systemPrompt: "指示", timeoutSec: 120, scratch: "/s/0" };
const NEXT_ACTIONS_REQUEST = {
  checkout: "/repo",
  issue: "5",
  instruction: "指示",
  schema: "{}",
  timeoutSec: 600,
  otelAttributes: "a=b",
  scratch: "/s/run",
};

// project.json の中身を config にした project で、headlessAgentOf で選んだ agent の操作を呼んだ結果。投げたら { error: 文 }
function callWithProject(config: Record<string, unknown>): Record<string, unknown> {
  const repo = mkdtempSync(join(tmpdir(), "agent-headless-"));
  mkdirSync(join(repo, "core/src/lib/agent"), { recursive: true });
  mkdirSync(join(repo, "agent/src/plain"), { recursive: true });
  mkdirSync(join(repo, "agent/src/headless"), { recursive: true });
  mkdirSync(join(repo, "project"));
  copyFileSync(join(LIB, "agent/agent.ts"), join(repo, "core/src/lib/agent/agent.ts"));
  for (const name of ["registry.ts", "project-config.ts"]) copyFileSync(join(LIB, name), join(repo, "core/src/lib", name));
  writeFileSync(join(repo, "agent/src/plain/agent.ts"), "export default { IDLE_MIN: 1 };\n");
  writeFileSync(join(repo, "agent/src/headless/agent.ts"), HEADLESS_AGENT);
  writeFileSync(
    join(repo, "agent/agents.json"),
    JSON.stringify([
      { name: "plain", module: "src/plain/agent.ts" },
      { name: "headless", module: "src/headless/agent.ts" },
    ]),
  );
  writeFileSync(join(repo, "project/project.json"), JSON.stringify(config));
  const out = join(repo, "result");
  writeFileSync(
    join(repo, "call.ts"),
    `import { writeFileSync } from "node:fs";
import { headlessAgentOf, nextActionsModelOf, runNextActionsHeadless, summarizeHeadless, summaryModelOf } from ${JSON.stringify(join(repo, "core/src/lib/agent/agent.ts"))};
let result;
try {
  const agent = headlessAgentOf(${JSON.stringify(join(repo, "project"))});
  result = {
    name: agent.name,
    summaryModel: summaryModelOf(agent),
    summary: await summarizeHeadless(agent, ${JSON.stringify(SUMMARY_REQUEST)}),
    nextActionsModel: nextActionsModelOf(agent),
    nextActions: await runNextActionsHeadless(agent, ${JSON.stringify(NEXT_ACTIONS_REQUEST)}),
  };
} catch (e) {
  result = { error: e.message };
}
writeFileSync(${JSON.stringify(out)}, JSON.stringify(result));
`,
  );
  const child = spawnSync(process.execPath, [join(repo, "call.ts")], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  return { ...JSON.parse(readFileSync(out, "utf8")), projectJson: join(repo, "project/project.json") };
}

test("project.json に agent の欄が無ければ登録の先頭を選び、操作を持たないので名前つきの理由で失敗を返す", () => {
  const r = callWithProject({ name: "demo" });
  assert.equal(r.name, "plain");
  assert.equal(r.summaryModel, null);
  assert.deepEqual(r.summary, { ok: false, reason: "この agent（plain）は要約を作れない" });
  assert.equal(r.nextActionsModel, null);
  assert.deepEqual(r.nextActions, { ok: false, reason: "この agent（plain）では next-actions を使えません" });
});

test("project.json の agent に登録の名前があればその実装を選び、要求をそのまま run に渡して結果をそのまま返す", () => {
  const r = callWithProject({ name: "demo", agent: "headless" });
  assert.equal(r.name, "headless");
  assert.equal(r.summaryModel, "m-summary");
  const summary = r.summary as { ok: boolean; text: string; elapsedSec: number; costUsd: number | null };
  assert.deepEqual({ ...summary, text: JSON.parse(summary.text) }, { ok: true, text: SUMMARY_REQUEST, elapsedSec: 7, costUsd: 0.25 });
  assert.equal(r.nextActionsModel, "m-next");
  assert.deepEqual(r.nextActions, { ok: true, structured: NEXT_ACTIONS_REQUEST, costUsd: null });
});

test("project.json の agent が登録に無い名前なら、ほかの実装に倒さずに投げる", () => {
  const r = callWithProject({ agent: "nowhere" });
  assert.match(String(r.error), /agents\.json に nowhere がありません$/);
});

test("project.json の agent が空の文字列か文字列でなければ、project.json のパスと値を入れて投げる", () => {
  for (const value of ["", 3, null]) {
    const r = callWithProject({ agent: value });
    assert.equal(r.error, `${r.projectJson} の agent が空でない文字列ではありません: ${JSON.stringify(value)}`, `値 ${JSON.stringify(value)}`);
  }
});
