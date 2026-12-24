// 引き継ぎの提案の決まり（src/lib/handoff-proposal.ts）と Claude の設定フォルダ（src/lib/claude-config.ts）。
// report を通した添え書きは tests/run.sh の test_report_*handoff*・test_report_reads_transcript_in_project_config_dir
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeConfigDirOf, useClaudeConfigOf } from "../src/lib/claude-config.ts";
import {
  coordinatorSessionOf,
  formatTokens,
  handoffProposalDue,
  handoffProposalLine,
  markHandoffProposed,
} from "../src/lib/handoff-proposal.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "handoff-proposal-"));
}

test("formatTokens は jq の round（0.5 は 0 から遠い側）と同じ丸めで書く", () => {
  const cases: [number, string][] = [
    [149842, "150k"],
    [100000, "100k"],
    [100499, "100k"],
    [100500, "101k"],
    [99950, "100k"],
    [94372, "94.4k"],
    [94350, "94.4k"],
    [1000, "1k"],
    [1049, "1k"],
    [1050, "1.1k"],
    [999, "999"],
    [901, "901"],
  ];
  for (const [tokens, label] of cases) assert.equal(formatTokens(tokens), label, `${tokens}`);
});

test("handoffProposalDue は閾値以上で、同じ会話の前の提案から STEP 以上増えたときだけ真", () => {
  const project = tempDir();
  assert.equal(handoffProposalDue(project, "s1", 199999, 200000), false);
  assert.equal(handoffProposalDue(project, "s1", 200000, 200000), true);
  markHandoffProposed(project, "s1", 210000);
  assert.equal(readFileSync(join(project, "handoff-proposed"), "utf8"), "s1 210000\n");
  assert.equal(handoffProposalDue(project, "s1", 259999, 200000), false);
  assert.equal(handoffProposalDue(project, "s1", 260000, 200000), true);
  // 会話が変わった（/clear）なら、前の提案に関わらず出す
  assert.equal(handoffProposalDue(project, "s2", 200000, 200000), true);
  // context の欄が無い印は 0 から数える
  writeFileSync(join(project, "handoff-proposed"), "s1\n");
  assert.equal(handoffProposalDue(project, "s1", 200000, 200000), true);
});

test("handoffProposalLine は今の context と引き継いだ直後の context を書く", () => {
  assert.equal(
    handoffProposalLine(262000),
    "「context が 262k です。席を外すなら先に引き継ぐと、prompt cache が切れた後に書き直す会話が約 110k に減ります（引き継ぐなら「引き継いで」）」",
  );
});

test("coordinatorSessionOf は coordinator-session の 1 行目で、無い・空なら null", () => {
  const project = tempDir();
  assert.equal(coordinatorSessionOf(project), null);
  writeFileSync(join(project, "coordinator-session"), "\n");
  assert.equal(coordinatorSessionOf(project), null);
  writeFileSync(join(project, "coordinator-session"), "aaaa-bbbb\n");
  assert.equal(coordinatorSessionOf(project), "aaaa-bbbb");
});

const savedConfig = process.env.CLAUDE_CONFIG_DIR;
afterEach(() => {
  if (savedConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfig;
});

test("useClaudeConfigOf は project の設定フォルダを CLAUDE_CONFIG_DIR にし、持たない project では環境に触れない", () => {
  const project = tempDir();
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo" }));
  process.env.CLAUDE_CONFIG_DIR = "/before";
  assert.equal(claudeConfigDirOf(project), "");
  useClaudeConfigOf(project);
  assert.equal(process.env.CLAUDE_CONFIG_DIR, "/before");
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo", claudeConfigDir: "/sub" }));
  useClaudeConfigOf(project);
  assert.equal(process.env.CLAUDE_CONFIG_DIR, "/sub");
  writeFileSync(join(project, "project.json"), "{");
  assert.throws(() => claudeConfigDirOf(project));
});
