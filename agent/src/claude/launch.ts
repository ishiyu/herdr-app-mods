// thread と coordinator の claude の起動の引数と --settings（許可の規則・hook の登録・env）を組み立てる。起動の手順（hostLaunch で
// terminal を作ってターンの始まりを待つ・open の入口が exec する）は層の外（lib/launch-thread.ts・bin/open.ts）に置く
import { fileURLToPath } from "node:url";
import { configDirEnvOf } from "./config-dir.ts";
import { coordinatorPluginDir } from "./project-files.ts";
import type { AgentLaunch } from "../../../core/src/lib/agent/agent.ts";

// thread の claude の hook の入口（hooks/）と、Artifact を遅延ロードにする Claude Code の plugin（defer-artifact/）。このファイルの
// 置き場から組むので、呼び出し元（中核）は Claude Code の plugin と hook の置き場を知らない
const PROMPT_SUBMITTED_HOOK = fileURLToPath(new URL("hooks/prompt-submitted", import.meta.url));
const TURN_STOPPED_HOOK = fileURLToPath(new URL("hooks/turn-stopped", import.meta.url));
const DEFER_ARTIFACT_PLUGIN = fileURLToPath(new URL("defer-artifact", import.meta.url));
const THREAD_MODELS = ["opus", "sonnet"];

// coordinator（open）と thread の --settings の env に ANTHROPIC_DEFAULT_OPUS_MODEL として渡す Opus の版。
// --model opus は Claude Code が決める最新の Opus を指すので、版を固定するためにこの env で opus の指す先を差し替える。
// --model と thread.json の model は opus のまま残すので、受け付ける model・effort の組・一覧の表示は変わらない。
// sonnet の thread にも同じ設定を渡すが、この env は opus の指す先だけを変えるので sonnet の版は変わらない。
// model を変えたターンは会話の cache を読めず全体を書き直す（開き直した coordinator・再開した thread の最初のターン）。
// 新しい Opus に戻すときは、この値を変えるか、env の欄ごと消す
const PINNED_OPUS_MODEL = "claude-opus-5-5";
// coordinator（open）と thread の claude から外す組み込みのツール。coordinator と thread では一度も使われていないのに、定義が
// API 呼び出しのたびの入力に載る。外す前に始めた会話も、再開（--resume・--continue）すると外れる。
// --disallowedTools は可変長の引数で、後ろの位置引数まで飲み込む（thread の最初のメッセージが deny のルールとして読まれ、thread が
// 入力待ちで止まる）ので、渡すときは直後に別のオプションを置く
const UNUSED_TOOLS = "Workflow,ScheduleWakeup,ReportFindings,ListAgents,ShareOnboardingGuide";
// 常駐の thread（start の --lean）の claude から、UNUSED_TOOLS のほかに外すツール。Skill を外すと skill の一覧も、Agent を外すと
// agent の一覧も載らない。--disable-slash-commands でも skill の一覧は消えるが、画面の /exit まで効かなくなるので使わない。
// Artifact を外すと、claude.ai の connector を残したまま、claude-artifacts の MCP server だけがつながらなくなる（Claude Code は、
// Artifact の deny があるとこの server をつながない）。--strict-mcp-config はほかの MCP server まで切るので使わない
const LEAN_UNUSED_TOOLS = "Skill,Agent,AskUserQuestion,Artifact";

// start の --model が受け付ける model。先頭が省いたときの値
export function threadModels(): string[] {
  return [...THREAD_MODELS];
}

// 決まった手順だけを行う軽い thread（handoff の memory の片付け）の model
export function lightThreadModel(): string {
  return "sonnet";
}

// thread の claude に渡す effort（reasoning effort）。model ごとに決めた組で、start も message の再開も同じ値を使う。claude は --resume で
// effort を引き継がない（渡さないと既定に戻る）ので、再開のたびに渡す。知らない model なら投げる
export function threadEffort(model: string): string {
  if (THREAD_MODELS.includes(model)) return "high";
  throw new Error(`thread の effort を決められない model です: ${model}`);
}

// シェルが 1 語として読んで元のパスに戻る文字列（claude が hook の command をシェルに渡すため）。シェルの特別な字と先頭の ~ の前に
// \ を付ける。改行を含むパスは扱わない。ふつうのパス（worktree の = を含む）では bash の printf '%q' と同じ文字列になる
export function shellWord(path: string): string {
  const escaped = path.replace(/[ \t!"#$&'()*;<>?[\\\]^`{|}]/g, "\\$&");
  return escaped.startsWith("~") ? `\\${escaped}` : escaped;
}

// 許可の規則。<bin>/<名前> のコマンドを、引数によらず確認なしで実行させる
function allowRules(bin: string, allowedCommands: string[]): string[] {
  return allowedCommands.map((name) => `Bash(${bin}/${name} *)`);
}

// thread の claude の --settings（skill の一覧を足す前）。キーの並びは移す前の bash の jq -nc と同じ（run.sh のテストが --settings の
// 文字列を比べる）。
// 入力を受けた時点で前の報告は済んだことになるので、報告の印を消す（hooks/prompt-submitted。バックグラウンドの作業の終わりの
// 知らせでは消さない）。done の後の入力に thread が報告せずに返事だけで答えたら、ターンの終わりに done の印を置き直す（Stop の
// hook の hooks/turn-stopped）。
// auto-memory は切る。thread は auto-memory に書かず（学びは project memory に書く）、索引は要る場面でだけ読めばよいのに、
// 切らないと索引（zumen-engine で約 10k トークン）が毎回の入力に載る。読む場面は prompt に書く（render-prompt.ts の {repo_memory_index}）。
// 次の入力の候補（prompt suggestion）は切る。thread の入力は coordinator が送るので候補は使われないのに、ターンごとに候補を作る
// 呼び出しが走る（2026-11-30〜12-06 のテレメトリで thread 分が $45.92/7 日）。coordinator は user が打つので残す。
// connectorsOff なら claude.ai の connector（Datadog・Slack・Claude Docs など）を切る
export function threadLaunchSettings(o: { bin: string; allowedCommands: string[]; otelAttributes: string; connectorsOff: boolean }): Record<string, unknown> {
  return {
    permissions: { allow: allowRules(o.bin, o.allowedCommands) },
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: shellWord(PROMPT_SUBMITTED_HOOK) }] }],
      Stop: [{ hooks: [{ type: "command", command: shellWord(TURN_STOPPED_HOOK) }] }],
    },
    autoMemoryEnabled: false,
    promptSuggestionEnabled: false,
    env: {
      OTEL_RESOURCE_ATTRIBUTES: o.otelAttributes,
      ANTHROPIC_DEFAULT_OPUS_MODEL: PINNED_OPUS_MODEL,
    },
    ...(o.connectorsOff ? { disableClaudeAiConnectors: true } : {}),
  };
}

// thread の claude を起動する argv（hostLaunch に渡す）。configEnv は project の設定フォルダを付ける env の前置き（config-dir.ts の
// configEnvOf）。resume なら session の会話を再開し、でなければ session を新しい会話の id にして始める。
// defer-artifact は Artifact を遅延ロードにする Claude Code の plugin。coordinator 用の command の plugin は渡さない。
// Claude in Chrome は、ブラウザを使う thread（start・message の --chrome）のほかは切る。切らないと、使わない thread でも system prompt の
// 節・MCP の指示・遅延ツールの名前 20 件が毎回の入力に載る。user の既定（claudeInChromeDefaultEnabled）に左右されないよう、どちらの
// 場合も明示して渡す。常駐の thread（start の --lean）は、決まった手順を定期実行で繰り返し、context が大きくなるたびに作り直すので、
// 使わない一覧とツールを読み込まずに、起動直後の入力を小さくする
export function threadLaunchArgv(o: {
  configEnv: string[];
  model: string;
  effort: string;
  chrome: boolean;
  lean: boolean;
  display: string;
  promptFile: string;
  settings: Record<string, unknown>;
  session: string;
  resume: boolean;
  message: string;
}): string[] {
  return [
    ...o.configEnv,
    "claude",
    "--model",
    o.model,
    "--effort",
    o.effort,
    o.chrome ? "--chrome" : "--no-chrome",
    "--permission-mode",
    "auto",
    "--disallowedTools",
    o.lean ? `${UNUSED_TOOLS},${LEAN_UNUSED_TOOLS}` : UNUSED_TOOLS,
    "--name",
    o.display,
    "--append-system-prompt-file",
    o.promptFile,
    "--settings",
    JSON.stringify(o.settings),
    "--plugin-dir",
    DEFER_ARTIFACT_PLUGIN,
    o.resume ? "--resume" : "--session-id",
    o.session,
    o.message,
  ];
}

// coordinator の claude の起動。作業フォルダは project のフォルダ。
// SessionStart hook は coordinator の会話の id を sessionFile（project の coordinator-session）に書く。見張りと report が coordinator の
// 会話の記録から context と最後の応答の時刻を取り、引き継ぎを提案させるのに使う。/clear で会話の id が変わるので、起動・再開・/clear の
// たびに動く SessionStart で書く。hook の stdout は会話に入るので出さない。パスは単一引用符で囲む（worktree のパスなどに = が入る）
// disableClaudeAiConnectors: coordinator は claude.ai の connector（Slack・Datadog・Claude Docs など）を使わない（thread に
// 任せる）のに、MCP の指示とツールの名前が毎回の入力に載る。thread は使う project があるので、thread の起動では
// project の設定（threadConnectors）で切ったときだけ切る。
// skillSettings は skill の一覧（skill-overrides.ts の withKeptSkills）で、--settings の最後に足す
export function coordinatorLaunchOf(o: {
  configDir: string;
  projectDir: string;
  bin: string;
  allowedCommands: string[];
  sessionFile: string;
  otelAttributes: string;
  skillSettings: Record<string, unknown>;
  display: string;
  promptFile: string;
  resume: boolean;
}): AgentLaunch {
  const sessionFile = `'${o.sessionFile.replaceAll("'", "'\\''")}'`;
  const settings = {
    permissions: { allow: allowRules(o.bin, o.allowedCommands) },
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: `jq -r .session_id > ${sessionFile}.tmp && mv ${sessionFile}.tmp ${sessionFile}` }] }] },
    disableClaudeAiConnectors: true,
    env: { OTEL_RESOURCE_ATTRIBUTES: o.otelAttributes, ANTHROPIC_DEFAULT_OPUS_MODEL: PINNED_OPUS_MODEL },
    ...o.skillSettings,
  };
  // model と effort は --continue で開き直すときも渡す。claude は --continue で model は引き継ぐが effort は引き継がない
  // （渡さないと既定に戻る）。渡せば前の会話の値より優先される
  const args = [
    "--permission-mode",
    "auto",
    "--model",
    "opus",
    "--effort",
    "high",
    // Agent: coordinator は subagent を起動しない（調べる作業は thread に任せる）のに、ツールの定義と agent の一覧が毎回の
    // 入力に載る。thread は使うので、UNUSED_TOOLS には入れない
    "--disallowedTools",
    `${UNUSED_TOOLS},Agent`,
    // coordinator はブラウザを操作しない（thread に任せる）のに、Claude in Chrome の指示とツールの名前が毎回の入力に載る
    "--no-chrome",
    // coordinator は MCP のツールを使わない（調べる作業は thread に任せる）のに、MCP の指示と遅延ツールの名前が毎回の入力に載る。
    // 作業フォルダ（repo の .local/local-projects/<name>）から上へたどって repo の .mcp.json が読まれる（zumen-engine の Datadog・
    // Terraform）。--strict-mcp-config は --mcp-config で渡したもののほかの MCP を読まない（user・project・plugin の MCP とも）。
    // thread の起動は coordinator の引数を受け継がないので、thread はこれまでどおり読む
    "--strict-mcp-config",
    "--name",
    o.display,
    "--append-system-prompt-file",
    o.promptFile,
    "--settings",
    JSON.stringify(settings),
    // /pj:clear・/pj:exit・/pj:umbrella・/pj:overview・/pj:relay・/pj:merged・/pj:dashboard-thread-count・/pj:status の
    // command だけの plugin（project-files.ts の writeCoordinatorCommands が展開する）。
    // 言葉で頼まれたときと回送が届いたときは、coordinator が Skill ツールで同じ本文を読み込む
    "--plugin-dir",
    coordinatorPluginDir(o.projectDir),
    // Artifact を遅延ロードにする Claude Code の plugin（thread と共有する）
    "--plugin-dir",
    DEFER_ARTIFACT_PLUGIN,
  ];
  // project のフォルダを作業フォルダにするのは coordinator だけなので、--continue が拾うのは前回の coordinator の会話。
  // /clear の後に開き直しても、/clear より後の会話を拾う
  if (o.resume) args.push("--continue");
  return { cwd: o.projectDir, ...configDirEnvOf(o.configDir), program: "claude", args };
}
