// prompt の雛形・command の雛形・中核の利用者向けの文に差し込む Claude Code の語と段落（中核の AgentTerms）。描いた文がいままでの
// Claude Code の文と同じバイト列になる値にする。モデル（要約の model は画面なしの要約の操作と同じ値）・指示のファイル・設定フォルダの欄・plugin の名前は、実装のほかの所が使う定数から
// 作り、写しを持たない
import type { AgentTerms } from "../../../core/src/lib/agent/agent.ts";
import { CONFIG_DIR_FIELD } from "./config-dir.ts";
import { summaryHeadless } from "./headless.ts";
import { lightThreadModel, threadModels } from "./launch.ts";
import { COMMANDS_PLUGIN_NAME, INSTRUCTIONS_FILE } from "./project-files.ts";

export const terms: AgentTerms = {
  name: "claude",
  product: "Claude Code",
  brand: "Claude",
  scratchpad: "scratchpad",
  instructionsFile: INSTRUCTIONS_FILE,
  configDirField: CONFIG_DIR_FIELD,
  repoMemory: "auto-memory",
  browserTool: "Claude in Chrome",
  browserToolNames: "mcp__claude-in-chrome__*",
  connectors: "claude.ai の connector",
  connectorExamples: "Datadog・Slack・Claude Docs など",
  threadModel: threadModels()[0],
  lightThreadModel: lightThreadModel(),
  summaryModel: summaryHeadless.model,
  clearCommand: "/clear",
  exitCommand: "/exit",
  commandLoader: "Skill ツールで",
  commandNoReload: "この command を Skill ツールで呼び直す必要はありません。",
  commandArguments: "$ARGUMENTS",
  backgroundRun: "Bash の `run_in_background`",
  backgroundWork: "バックグラウンドで動いているコマンドか subagent",
  worktreeToolNote: "EnterWorktree は使わない。",
  backgroundStopLine:
    "- `done` を報告する前に、この会話で `run_in_background` で起動して動いているコマンド（試しの道具・テストの実行・待ちの `sleep` など）とバックグラウンドの subagent を TaskStop で止める。動いたまま終えると、ターンを終えても thread が作業中と出続ける。done の後も動かしておくもの（user に頼まれたポートの転送など）は、report.md に何をなぜ残したかを書く。thread を片付けると止まる",
  artifactToolLine: "- Artifact ツールは、使うときに `ToolSearch` を `select:Artifact` で呼んで読み込む（キーワードで探すと `ArtifactData`・`ArtifactComments` なども読み込まれる）",
  namedSkillLine: "- skill の一覧に名前しか無い skill も、brief や決まりに名前があれば、その名前で Skill ツールから呼べる",
  command: (name) => `${COMMANDS_PLUGIN_NAME}:${name}`,
  typedCommand: (name) => `/${COMMANDS_PLUGIN_NAME}:${name}`,
  typedCommandNote: (text) => `（\`${COMMANDS_PLUGIN_NAME}:\` を省いた \`/${text}\` は command にならない）`,
};
