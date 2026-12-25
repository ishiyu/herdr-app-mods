// thread と coordinator の中で動く agent との境目。中核のコマンドは agent に固有の知識（会話の記録・画面・起動の引数・hook の入力）を
// 持たず、ここの関数だけを使う。実装は中核の外（agent/src/<名前>/agent.ts）に置き、agent/agents.json の登録の先頭を起動時に 1 回
// 読み込む。中核が特定の agent の名前を知らずに済むようにするため。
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

// 終わったターン（入力の id が <turn>）の判定。最後の返事の文（<lastMessage>）が <会話の記録> に書かれるまで待ってから見る。
//   passed     次の入力の行が先に記録に入った。このターンの返事は最後の人の入力より前になり、待っても現れない（失敗ではない）
//   unwritten  待つ上限まで待っても返事が書かれない
//   judged     最後の人の入力の後にツールを使ったか（used。人の入力が無ければ null）と、その入力の id（human）
// 記録を読めなければ投げる
export type StoppedTurn = { kind: "passed" } | { kind: "unwritten" } | { kind: "judged"; used: boolean | null; human: unknown };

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
  fromHuman(text: unknown): boolean;
  humanInputAfter(transcript: string, size: number): "found" | "absent" | "unreadable";
  lastApiCallEpoch(session: string): number | null;
  lastLineEpoch(transcript: string): number | null;
  transcriptOf(session: string): string | null;
  turnEnded(session: string): boolean | null;
  turnProgressAfter(session: string, offset: number): TurnProgress | null;
  // hook の入力。MISSING_TRANSCRIPT は会話の記録のパスが入力に無いときの理由の文
  MISSING_TRANSCRIPT: string;
  readPromptSubmittedInput(): { dir: string; prompt: string; promptId: string; transcript: string };
  readTurnStoppedInput(): { dir: string; transcript: string; lastMessage: string; promptId: string };
  judgeStoppedTurn(transcript: string, lastMessage: string, turn: string): StoppedTurn;
  // skill の一覧
  rememberThreadSkillNames(session: string, offset: number): boolean;
  threadSkillNamesSeenFile(): string;
  withKeptSkills(settings: Record<string, unknown>, keepFile: string, workDir: string, what: string, stopped: string): Record<string, unknown> | null;
  withThreadSkills(settings: Record<string, unknown>, dir: string, templates: string): Record<string, unknown> | null;
  // prompt cache。最後の応答から IDLE_MIN 分たったら延ばし、LATEST_MIN 分を過ぎたら送らない
  IDLE_MIN: number;
  LATEST_MIN: number;
  lastRequestCacheOf(transcript: string): { ttl: string; apiError: boolean } | null;
  autoMemoryIndexOf(checkout: string): string | null;
  scratchpadOf(paths: string[], session: string): { path: string } | { note: string } | null;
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
    commandsPluginDir: string;
    mod: string;
    resume: boolean;
  }): AgentLaunch;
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
    mod: string;
    session: string;
    resume: boolean;
    message: string;
  }): string[];
  threadLaunchSettings(o: { bin: string; allowedCommands: string[]; otelAttributes: string; connectorsOff: boolean }): Record<string, unknown>;
};

const driver = loadRegistered<AgentDriver>("agent/agents.json");

export const MISSING_TRANSCRIPT = driver.MISSING_TRANSCRIPT;
export const IDLE_MIN = driver.IDLE_MIN;
export const LATEST_MIN = driver.LATEST_MIN;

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

export function fromHuman(text: unknown): boolean {
  return driver.fromHuman(text);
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

export function readPromptSubmittedInput(): { dir: string; prompt: string; promptId: string; transcript: string } {
  return driver.readPromptSubmittedInput();
}

export function readTurnStoppedInput(): { dir: string; transcript: string; lastMessage: string; promptId: string } {
  return driver.readTurnStoppedInput();
}

export function judgeStoppedTurn(transcript: string, lastMessage: string, turn: string): StoppedTurn {
  return driver.judgeStoppedTurn(transcript, lastMessage, turn);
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

export function withThreadSkills(settings: Record<string, unknown>, dir: string, templates: string): Record<string, unknown> | null {
  return driver.withThreadSkills(settings, dir, templates);
}

export function lastRequestCacheOf(transcript: string): { ttl: string; apiError: boolean } | null {
  return driver.lastRequestCacheOf(transcript);
}

export function autoMemoryIndexOf(checkout: string): string | null {
  return driver.autoMemoryIndexOf(checkout);
}

export function scratchpadOf(paths: string[], session: string): { path: string } | { note: string } | null {
  return driver.scratchpadOf(paths, session);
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

export function threadEffort(model: string): string {
  return driver.threadEffort(model);
}

export function threadLaunchArgv(o: Parameters<AgentDriver["threadLaunchArgv"]>[0]): string[] {
  return driver.threadLaunchArgv(o);
}

export function threadLaunchSettings(o: Parameters<AgentDriver["threadLaunchSettings"]>[0]): Record<string, unknown> {
  return driver.threadLaunchSettings(o);
}
