// Claude Code の agent の実装の入口。中核（core/src/lib/agent/agent.ts）が agent/agents.json の登録から読み込む。
// 中の名前は Claude Code の語のまま残し、約束（AgentDriver）の agent によらない名前にここで対応させる
import type { AgentDriver } from "../../../core/src/lib/agent/agent.ts";
import { autoMemoryIndexOf } from "./auto-memory.ts";
import { checkConfigDirOption, claudeConfigDirOf, configEnvOf, putClaudeConfigDir, setClaudeConfigDir, useClaudeConfigOf } from "./config-dir.ts";
import { draftBeforeStop, pressStash, sendKeepingDraft, sendNowKeepingDraft } from "./draft.ts";
import { claudeWithIn, claudeWithSessionIn, isClaudeWith } from "./foreground.ts";
import { nextActionsHeadless, summaryHeadless } from "./headless.ts";
import { inputBoxHolds, inputBoxStateOf, screenOf } from "./input-box.ts";
import { coordinatorLaunchOf, lightThreadModel, threadEffort, threadLaunchArgv, threadLaunchSettings, threadModels } from "./launch.ts";
import { IDLE_MIN, LATEST_MIN, lastRequestCacheOf } from "./prompt-cache.ts";
import { coordinatorSkillsTemplate, writeCoordinatorCommands, writeProjectInstructions } from "./project-files.ts";
import { pointsToClaudeScratch, scratchpadOf } from "./scratchpad.ts";
import { rememberThreadSkillNames, threadSkillNamesSeenFile, withKeptSkills, withThreadSkills } from "./skill-overrides.ts";
import { terms } from "./terms.ts";
import {
  contextTokensOf,
  humanInputAfter,
  lastApiCallEpoch,
  lastLineEpoch,
  transcriptOf,
  turnEnded,
  turnProgressAfter,
} from "./transcript.ts";

export default {
  checkAgentConfigDirOption: checkConfigDirOption,
  agentConfigDirOf: claudeConfigDirOf,
  agentLaunchEnvOf: configEnvOf,
  setAgentConfigDir: setClaudeConfigDir,
  useAgentConfigOf: useClaudeConfigOf,
  contextTokensOf,
  humanInputAfter,
  lastApiCallEpoch,
  lastLineEpoch,
  transcriptOf,
  turnEnded,
  turnProgressAfter,
  rememberThreadSkillNames,
  threadSkillNamesSeenFile,
  withKeptSkills,
  withThreadSkills,
  coordinatorSkillsTemplate,
  putAgentConfigDir: putClaudeConfigDir,
  writeProjectInstructions,
  writeCoordinatorCommands,
  pointsToAgentScratch: pointsToClaudeScratch,
  IDLE_MIN,
  LATEST_MIN,
  lastRequestCacheOf,
  repoMemoryIndexOf: autoMemoryIndexOf,
  agentTempDirOf: scratchpadOf,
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
  threadModels,
  lightThreadModel,
  threadEffort,
  threadLaunchArgv,
  threadLaunchSettings,
  summaryHeadless,
  nextActionsHeadless,
  terms,
} satisfies AgentDriver;
