// Claude Code の agent の実装の入口。中核（core/src/lib/agent/agent.ts）が agent/agents.json の登録から読み込む。
// 中の名前は Claude Code の語のまま残し、約束（AgentDriver）の agent によらない名前にここで対応させる
import type { AgentDriver } from "../../../core/src/lib/agent/agent.ts";
import { autoMemoryIndexOf } from "./auto-memory.ts";
import { checkConfigDirOption, claudeConfigDirOf, configEnvOf, setClaudeConfigDir, useClaudeConfigOf } from "./config-dir.ts";
import { draftBeforeStop, pressStash, sendKeepingDraft, sendNowKeepingDraft } from "./draft.ts";
import { claudeWithIn, claudeWithSessionIn, isClaudeWith } from "./foreground.ts";
import { nextActionsHeadless, summaryHeadless } from "./headless.ts";
import { MISSING_TRANSCRIPT, readPromptSubmittedInput, readTurnStoppedInput } from "./hook-input.ts";
import { inputBoxHolds, inputBoxStateOf, screenOf } from "./input-box.ts";
import { coordinatorLaunchOf, threadEffort, threadLaunchArgv, threadLaunchSettings } from "./launch.ts";
import { IDLE_MIN, LATEST_MIN, lastRequestCacheOf } from "./prompt-cache.ts";
import { scratchpadOf } from "./scratchpad.ts";
import { rememberThreadSkillNames, threadSkillNamesSeenFile, withKeptSkills, withThreadSkills } from "./skill-overrides.ts";
import {
  contextTokensOf,
  fromHuman,
  humanInputAfter,
  lastApiCallEpoch,
  lastLineEpoch,
  transcriptOf,
  turnEnded,
  turnProgressAfter,
} from "./transcript.ts";
import { judgeStoppedTurn } from "./turn-judge.ts";

export default {
  checkAgentConfigDirOption: checkConfigDirOption,
  agentConfigDirOf: claudeConfigDirOf,
  agentLaunchEnvOf: configEnvOf,
  setAgentConfigDir: setClaudeConfigDir,
  useAgentConfigOf: useClaudeConfigOf,
  contextTokensOf,
  fromHuman,
  humanInputAfter,
  lastApiCallEpoch,
  lastLineEpoch,
  transcriptOf,
  turnEnded,
  turnProgressAfter,
  MISSING_TRANSCRIPT,
  readPromptSubmittedInput,
  readTurnStoppedInput,
  judgeStoppedTurn,
  rememberThreadSkillNames,
  threadSkillNamesSeenFile,
  withKeptSkills,
  withThreadSkills,
  IDLE_MIN,
  LATEST_MIN,
  lastRequestCacheOf,
  autoMemoryIndexOf,
  scratchpadOf,
  agentWithIn: claudeWithIn,
  agentWithSessionIn: claudeWithSessionIn,
  isAgentWith: isClaudeWith,
  inputBoxHolds,
  inputBoxStateOf,
  screenOf,
  draftBeforeStop,
  pressStash,
  sendKeepingDraft,
  sendNowKeepingDraft,
  coordinatorLaunchOf,
  threadEffort,
  threadLaunchArgv,
  threadLaunchSettings,
  summaryHeadless,
  nextActionsHeadless,
} satisfies AgentDriver;
