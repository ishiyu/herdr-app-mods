// agent の層の入口。thread と coordinator の中で動く agent（いまは Claude Code）に固有の知識は agent/ の下に置き、層の外
// （bin/ と lib/ の直下）はこのファイルだけを import する（tests/run.sh の test_ts_calls_claude_code_only_through_agent）。
// 層の外が読む名前は agent によらない語にする。中の実装（claude-code/）の名前は Claude Code の語のまま
export {
  checkConfigDirOption as checkAgentConfigDirOption,
  claudeConfigDirOf as agentConfigDirOf,
  configEnvOf as agentLaunchEnvOf,
  setClaudeConfigDir as setAgentConfigDir,
  useClaudeConfigOf as useAgentConfigOf,
} from "./claude-code/config-dir.ts";
export {
  contextTokensOf,
  fromHuman,
  humanInputAfter,
  lastApiCallEpoch,
  lastLineEpoch,
  transcriptOf,
  turnEnded,
  turnProgressAfter,
  type TurnProgress,
} from "./claude-code/transcript.ts";
export { MISSING_TRANSCRIPT, readPromptSubmittedInput, readTurnStoppedInput } from "./claude-code/hook-input.ts";
export { judgeStoppedTurn } from "./claude-code/turn-judge.ts";
export { rememberThreadSkillNames, threadSkillNamesSeenFile, withKeptSkills, withThreadSkills } from "./claude-code/skill-overrides.ts";
export { IDLE_MIN, LATEST_MIN, lastRequestCacheOf } from "./claude-code/prompt-cache.ts";
export { autoMemoryIndexOf } from "./claude-code/auto-memory.ts";
export { scratchpadOf } from "./claude-code/scratchpad.ts";
export {
  claudeWithIn as agentWithIn,
  claudeWithSessionIn as agentWithSessionIn,
  isClaudeWith as isAgentWith,
  type ClaudeWith as AgentWith,
} from "./claude-code/foreground.ts";
export { inputBoxHolds, inputBoxStateOf, screenOf } from "./claude-code/input-box.ts";
export { draftBeforeStop, pressStash, sendKeepingDraft, sendNowKeepingDraft } from "./claude-code/draft.ts";
export { coordinatorLaunchOf, threadEffort, threadLaunchArgv, threadLaunchSettings, type AgentLaunch } from "./claude-code/launch.ts";
