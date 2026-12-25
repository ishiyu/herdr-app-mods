// thread と coordinator の中で動く agent との境目。中核のコマンドは agent に固有の知識（会話の記録・画面・起動の引数・hook の入力）を
// 持たず、ここの関数だけを使う。実装は中核の外（agent/src/<名前>/agent.ts）に置き、agent/agents.json の登録の先頭を起動時に 1 回
// 読み込む。中核が特定の agent の名前を知らずに済むようにするため。agent の hook の入口も実装の側に置き、入口は中核の
// 「入力が届いた」「ターンが終わった」（lib/turn-events.ts）を lib/agent-api.ts から呼ぶ。
// 実装は AgentDriver の形の default の export を持つ（実装の側で satisfies AgentDriver を付ける。読み込みは文字列のパスなので、
// 登録と実装の対応は型の検査に入らない）。境界を渡る型の正本はこのファイルで、実装は import type で読む。
// 実装が実行時に使う中核の部品は lib/agent-api.ts が渡す。このファイルは agent-api.ts を import しない（循環する）
import { loadRegistered } from "../registry.ts";

// 会話の記録の、先頭から <バイト数> より後ろ（tail -c +<バイト数 + 1> と同じくバイトで数える）で、最初のメッセージのターンが
// どこまで進んだか。記録を読めなければ null。
//   none      メッセージ（type が user の行）がまだ無い。記録のファイルが無いときも
//   received  メッセージはあるが、その後に API への送信（api-request・api-request-shape）も応答（assistant）も無い
//   started   メッセージの後に API への送信か応答がある
// claude は API に送る前に取り消されたメッセージを会話から外して入力欄に戻すが、記録の user の行は残す（t044）ので、user の行だけでは
// ターンが始まったと言えない。--resume では既存の記録に追記され、メッセージより前にほかの行も書かれるので、大きさの増加では判定しない
export type TurnProgress = "none" | "received" | "started";

// terminal の前面で、prompt ファイルを渡された agent が動いているか。
//   running     動いている
//   stopped     動いていない（terminal がもう無い not_found を含む）
//   unreadable  host から読めなかった。「動いていない」と同じに扱うと、message が動いている agent の横に同じ会話をもう 1 本起こす
export type AgentWith = "running" | "stopped" | "unreadable";

// プログラムの起動。作業フォルダに移り、環境変数を付けて外してから program を args で起動する。agent によらない形で、
// bin/open の入口がそのまま当てて exec する
export type AgentLaunch = { cwd: string; setEnv: [string, string][]; unsetEnv: string[]; program: string; args: string[] };

// 止める前に、入力欄に止めると消えるもの（人の書きかけ・退避）が無いかを確かめた結果
//   clear           画面が読めない・入力欄が見えない・入力欄が空。確かめる物が無い
//   suggestion      入力欄の中身は agent が出した次の入力の候補だった（退避のキーで何も起きない）か、待つ間に入力欄が空になった
//                   （人が送ったか消した。呼び出し側が状態を見直す）
//   stashed         退避の印がある
//   unreadable      待つ間に入力欄が見えなくなった（ダイアログなどが出ている）
//   typing          待つ間に入力欄の中身が変わった（人が打っている）
//   draft-restored  人の書きかけだった。退避して確かめた後、もう一度押して入力欄に戻した
//   draft-stashed   人の書きかけだった。退避して確かめた後、入力欄に戻せなかった
//   failed          待つ間・押した後の画面が host から読めない、または最初の退避のキーを押せない（理由は host が stderr に出す）
export type DraftBeforeStop = "clear" | "suggestion" | "stashed" | "unreadable" | "typing" | "draft-restored" | "draft-stashed" | "failed";

// 画面を 1 回読んだときの入力欄。上から順に判定する
//   unreadable  画面が読めない・入力欄が見えない（ダイアログなどが出ている）
//   stashed     退避の印がある
//   filled      入力欄が空でない。中身（box）は人の書きかけか、agent が出した次の入力の候補（画面は色を落とすので見分けられない）
//   empty       入力欄が空
export type InputBoxState = { kind: "unreadable" } | { kind: "stashed" } | { kind: "filled"; box: string } | { kind: "empty" };

// prompt の雛形・command の雛形・中核の利用者向けの文に差し込む、agent に固有の語と段落。雛形の {agent:<キー>}・{agent:<キー>:<引数>}
// （bin/render-prompt.ts の expandPartMarks）と、TS の文の agentTerms.<キー> から引く。手順の文は中核に 1 つ置き、agent の名前・ツール・
// 機能に触れる所だけを agent ごとに持つため。値の文字列が空なら、印だけの行はその行ごと書かない（*Line の段落を持たない agent のため）
export type AgentTerms = {
  // 動いているプログラムの名前（「thread の claude」など）
  name: string;
  // 製品の名前（許可の確認を出す・返事を催促する主体）
  product: string;
  // アカウント・一時フォルダの持ち主の名前
  brand: string;
  // thread の片付けで消える一時フォルダの呼び名
  scratchpad: string;
  // project のフォルダに置く、agent が起動時に読む指示のファイルの名前
  instructionsFile: string;
  // project.json の、agent の設定フォルダ（アカウント）の欄の名前
  configDirField: string;
  // repo ごとに agent が持つメモの呼び名
  repoMemory: string;
  // ブラウザを操るツールの名前と、そのツールの名前の形
  browserTool: string;
  browserToolNames: string;
  // thread で読み込むかを切り替える外部の connector の呼び名と例
  connectors: string;
  connectorExamples: string;
  // thread の既定の model・軽い作業の model・報告の写しの要約の model
  threadModel: string;
  lightThreadModel: string;
  summaryModel: string;
  // 会話を空にする・終える操作（入力欄に打つ文字）
  clearCommand: string;
  exitCommand: string;
  // command を読み込む手段（「<commandLoader> <command(name)> を読み込む」の形で続く）
  commandLoader: string;
  // command の本文の、読み込み直さなくてよいという 1 文
  commandNoReload: string;
  // command の本文で、user が打った引数に置き換わる印
  commandArguments: string;
  // 終わりの知らせを待つ形でコマンドを走らせる手段
  backgroundRun: string;
  // ターンを終えた後も動き続ける作業の呼び名
  backgroundWork: string;
  // worktree を作るときに使わないツールの注記（文の後ろに続ける）
  worktreeToolNote: string;
  // thread の prompt の、agent のツールの使い方だけの行（行の全文。持たなければ空）
  backgroundStopLine: string;
  artifactToolLine: string;
  namedSkillLine: string;
  // coordinator の command の、読み込むときの名前と user が打つ形
  command: (name: string) => string;
  typedCommand: (name: string) => string;
  // user が打つ形を短く書くと command にならないことの注記。引数は短く書いた形（先頭の / を除く）
  typedCommandNote: (text: string) => string;
};

// coordinator の command の 1 本。説明と引数の例は agent によらない中身で、agent の実装が command の形にして書く
export type CoordinatorCommand = { name: string; description: string; argumentHint: string | null; text: string };

// 各関数の意味は、いまは実装が 1 つだけなので、その実装の同じ働きの関数の説明に書いてある。2 つ目の実装を足すときに、agent によらない語でここへ移す
export type AgentDriver = {
  // project の agent の設定フォルダ（アカウント）
  checkAgentConfigDirOption(value: string): { dir: string } | { reason: string };
  agentConfigDirOf(projectDir: string): string;
  agentLaunchEnvOf(projectDir: string): string[];
  setAgentConfigDir(dir: string): void;
  useAgentConfigOf(projectDir: string): void;
  // 会話の記録
  contextTokensOf(session: string): number | null;
  humanInputAfter(transcript: string, size: number): "found" | "absent" | "unreadable";
  lastApiCallEpoch(session: string): number | null;
  lastLineEpoch(transcript: string): number | null;
  transcriptOf(session: string): string | null;
  turnEnded(session: string): boolean | null;
  turnProgressAfter(session: string, offset: number): TurnProgress | null;
  // skill の一覧
  rememberThreadSkillNames(session: string, offset: number): boolean;
  threadSkillNamesSeenFile(): string;
  withKeptSkills(settings: Record<string, unknown>, keepFile: string, workDir: string, what: string, stopped: string): Record<string, unknown> | null;
  withThreadSkills(settings: Record<string, unknown>, dir: string): Record<string, unknown> | null;
  coordinatorSkillsTemplate(): string;
  // prompt cache。最後の応答から IDLE_MIN 分たったら延ばし、LATEST_MIN 分を過ぎたら送らない
  IDLE_MIN: number;
  LATEST_MIN: number;
  lastRequestCacheOf(transcript: string): { ttl: string; apiError: boolean } | null;
  repoMemoryIndexOf(checkout: string): string | null;
  agentTempDirOf(paths: string[], session: string): { path: string } | { note: string } | null;
  // 前面のプログラムの見分け
  agentWithIn(terminal: unknown, prompt: string): boolean;
  agentWithSessionIn(terminal: unknown, session: string): boolean;
  isAgentWith(terminal: string, prompt: string): AgentWith;
  // 画面の入力欄と書きかけの退避
  inputBoxHolds(screen: string, message: string): boolean;
  inputBoxStateOf(terminal: string): InputBoxState;
  screenOf(terminal: string): string | null;
  draftBeforeStop(terminal: string): DraftBeforeStop;
  pressStash(terminal: string): "failed" | "unread" | "stashed" | "suggestion";
  sendKeepingDraft(terminal: string, text: string, wait?: number): boolean;
  sendNowKeepingDraft(terminal: string, text: string): "sent" | "blocked" | "failed";
  // project のフォルダに置く、agent が読むファイル
  putAgentConfigDir(config: Record<string, unknown>, dir: string): void;
  writeProjectInstructions(projectDir: string, name: string): void;
  writeCoordinatorCommands(projectDir: string, commands: CoordinatorCommand[]): void;
  // 送り先で読めなくなる、agent の一時フォルダを指す行か
  pointsToAgentScratch(line: string, uid: number): boolean;
  // thread と coordinator の起動
  coordinatorLaunchOf(o: {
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
  }): AgentLaunch;
  threadModels(): string[];
  lightThreadModel(): string;
  threadEffort(model: string): string;
  threadLaunchArgv(o: {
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
  }): string[];
  threadLaunchSettings(o: { bin: string; allowedCommands: string[]; otelAttributes: string; connectorsOff: boolean }): Record<string, unknown>;
  // prompt と利用者向けの文に差し込む語
  terms: AgentTerms;
};

const driver = loadRegistered<AgentDriver>("agent/agents.json");

export const IDLE_MIN = driver.IDLE_MIN;
export const LATEST_MIN = driver.LATEST_MIN;
export const agentTerms: AgentTerms = driver.terms;

export function checkAgentConfigDirOption(value: string): { dir: string } | { reason: string } {
  return driver.checkAgentConfigDirOption(value);
}

export function agentConfigDirOf(projectDir: string): string {
  return driver.agentConfigDirOf(projectDir);
}

export function agentLaunchEnvOf(projectDir: string): string[] {
  return driver.agentLaunchEnvOf(projectDir);
}

export function setAgentConfigDir(dir: string): void {
  driver.setAgentConfigDir(dir);
}

export function useAgentConfigOf(projectDir: string): void {
  driver.useAgentConfigOf(projectDir);
}

export function contextTokensOf(session: string): number | null {
  return driver.contextTokensOf(session);
}

export function humanInputAfter(transcript: string, size: number): "found" | "absent" | "unreadable" {
  return driver.humanInputAfter(transcript, size);
}

export function lastApiCallEpoch(session: string): number | null {
  return driver.lastApiCallEpoch(session);
}

export function lastLineEpoch(transcript: string): number | null {
  return driver.lastLineEpoch(transcript);
}

export function transcriptOf(session: string): string | null {
  return driver.transcriptOf(session);
}

export function turnEnded(session: string): boolean | null {
  return driver.turnEnded(session);
}

export function turnProgressAfter(session: string, offset: number): TurnProgress | null {
  return driver.turnProgressAfter(session, offset);
}

export function rememberThreadSkillNames(session: string, offset: number): boolean {
  return driver.rememberThreadSkillNames(session, offset);
}

export function threadSkillNamesSeenFile(): string {
  return driver.threadSkillNamesSeenFile();
}

export function withKeptSkills(
  settings: Record<string, unknown>,
  keepFile: string,
  workDir: string,
  what: string,
  stopped: string,
): Record<string, unknown> | null {
  return driver.withKeptSkills(settings, keepFile, workDir, what, stopped);
}

export function withThreadSkills(settings: Record<string, unknown>, dir: string): Record<string, unknown> | null {
  return driver.withThreadSkills(settings, dir);
}

export function coordinatorSkillsTemplate(): string {
  return driver.coordinatorSkillsTemplate();
}

export function putAgentConfigDir(config: Record<string, unknown>, dir: string): void {
  driver.putAgentConfigDir(config, dir);
}

export function writeProjectInstructions(projectDir: string, name: string): void {
  driver.writeProjectInstructions(projectDir, name);
}

export function writeCoordinatorCommands(projectDir: string, commands: CoordinatorCommand[]): void {
  driver.writeCoordinatorCommands(projectDir, commands);
}

export function pointsToAgentScratch(line: string, uid: number): boolean {
  return driver.pointsToAgentScratch(line, uid);
}

export function lastRequestCacheOf(transcript: string): { ttl: string; apiError: boolean } | null {
  return driver.lastRequestCacheOf(transcript);
}

export function repoMemoryIndexOf(checkout: string): string | null {
  return driver.repoMemoryIndexOf(checkout);
}

export function agentTempDirOf(paths: string[], session: string): { path: string } | { note: string } | null {
  return driver.agentTempDirOf(paths, session);
}

export function agentWithIn(terminal: unknown, prompt: string): boolean {
  return driver.agentWithIn(terminal, prompt);
}

export function agentWithSessionIn(terminal: unknown, session: string): boolean {
  return driver.agentWithSessionIn(terminal, session);
}

export function isAgentWith(terminal: string, prompt: string): AgentWith {
  return driver.isAgentWith(terminal, prompt);
}

export function inputBoxHolds(screen: string, message: string): boolean {
  return driver.inputBoxHolds(screen, message);
}

export function inputBoxStateOf(terminal: string): InputBoxState {
  return driver.inputBoxStateOf(terminal);
}

export function screenOf(terminal: string): string | null {
  return driver.screenOf(terminal);
}

export function draftBeforeStop(terminal: string): DraftBeforeStop {
  return driver.draftBeforeStop(terminal);
}

export function pressStash(terminal: string): "failed" | "unread" | "stashed" | "suggestion" {
  return driver.pressStash(terminal);
}

export function sendKeepingDraft(terminal: string, text: string, wait?: number): boolean {
  return driver.sendKeepingDraft(terminal, text, wait);
}

export function sendNowKeepingDraft(terminal: string, text: string): "sent" | "blocked" | "failed" {
  return driver.sendNowKeepingDraft(terminal, text);
}

export function coordinatorLaunchOf(o: Parameters<AgentDriver["coordinatorLaunchOf"]>[0]): AgentLaunch {
  return driver.coordinatorLaunchOf(o);
}

export function threadModels(): string[] {
  return driver.threadModels();
}

export function lightThreadModel(): string {
  return driver.lightThreadModel();
}

export function threadEffort(model: string): string {
  return driver.threadEffort(model);
}

export function threadLaunchArgv(o: Parameters<AgentDriver["threadLaunchArgv"]>[0]): string[] {
  return driver.threadLaunchArgv(o);
}

export function threadLaunchSettings(o: Parameters<AgentDriver["threadLaunchSettings"]>[0]): Record<string, unknown> {
  return driver.threadLaunchSettings(o);
}
