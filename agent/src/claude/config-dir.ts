// project の Claude の設定フォルダ（アカウント）。既定のアカウントには CLAUDE_CONFIG_DIR を付けない。~/.claude を明示して付けても、
// Claude Code は Keychain の認証の項目の名前を変え（変数があるとフォルダのパスから作る）、ログインが見えなくなる
import { realpathSync } from "node:fs";
import { isDirectory, jqRawOrEmpty, readProjectConfig } from "../../../core/src/lib/agent-api.ts";

// このプロセスの claude の設定フォルダ。会話の記録・skill・auto-memory の索引をここから引く。project が設定フォルダを持つときは、
// 呼び出すコマンドが先に useClaudeConfigOf（open は setClaudeConfigDir）で環境に入れておく
export function configDirInUse(): string {
  return process.env.CLAUDE_CONFIG_DIR || defaultConfigDir();
}

// 既定のアカウントの設定フォルダ（CLAUDE_CONFIG_DIR が無いときに Claude Code が使う）
function defaultConfigDir(): string {
  return `${process.env.HOME}/.claude`;
}

// project.json の、設定フォルダの欄の名前。coordinator の prompt にも terms.ts の configDirField で差し込む
export const CONFIG_DIR_FIELD = "claudeConfigDir";

// project.json の claudeConfigDir（bin/open の --config-dir が書く）。欄が無ければ空で、既定のアカウントを表す。
// project.json を読めなければ投げる
export function claudeConfigDirOf(projectDir: string): string {
  return jqRawOrEmpty(readProjectConfig(`${projectDir}/project.json`)[CONFIG_DIR_FIELD]);
}

// project.json の設定（書く前の値）に、bin/open の --config-dir で受けた設定フォルダを書く。空（既定のアカウント）なら欄を消す。
// 既にある欄は位置を変えず、無い欄は末尾に足す
export function putClaudeConfigDir(config: Record<string, unknown>, dir: string): void {
  if (dir === "") delete config[CONFIG_DIR_FIELD];
  else config[CONFIG_DIR_FIELD] = dir;
}

// project が設定フォルダを持つなら、このコマンドと子の環境の CLAUDE_CONFIG_DIR にする。会話の記録（transcript.ts の transcriptOf）を
// project の claude が書くフォルダで引き、子のコマンドを同じアカウントで動かすため。持たない project では環境に触れない
export function useClaudeConfigOf(projectDir: string): void {
  const dir = claudeConfigDirOf(projectDir);
  if (dir !== "") process.env.CLAUDE_CONFIG_DIR = dir;
}

// このコマンドと子の環境の CLAUDE_CONFIG_DIR を <フォルダ> にする。空なら外す（既定のアカウント）。useClaudeConfigOf と違い、
// terminal から受け継いだ値も外す。coordinator は open を打った terminal の環境を受け継ぐので、任せると別のアカウントで開く
export function setClaudeConfigDir(dir: string): void {
  if (dir !== "") process.env.CLAUDE_CONFIG_DIR = dir;
  else delete process.env.CLAUDE_CONFIG_DIR;
}

// bin/open の --config-dir の値の検査。default は既定のアカウント（空）。ある設定フォルダの絶対パスならそのまま返す（Claude Code は
// Keychain の項目の名前を渡されたパスの文字列から作るので、symlink を解いて返すと、ログインしたときの名前と変わる）。
// 受け付けなければ、user に見せる理由を返す
export function checkConfigDirOption(value: string): { dir: string } | { reason: string } {
  if (value === "default") return { dir: "" };
  const home = defaultConfigDir();
  if (!value.startsWith("/") || !isDirectory(value)) {
    return {
      reason: `--config-dir には、ある Claude の設定フォルダを絶対パスで渡してください: ${value}（まだ無ければ CLAUDE_CONFIG_DIR=<パス> claude auth login でログインすると作られます）`,
    };
  }
  if (isDirectory(home) && realpathSync(value) === realpathSync(home)) {
    return {
      reason: `--config-dir に既定の設定フォルダ（${home}）は渡せません。既定のアカウントに戻すときは --config-dir default を使ってください（明示して渡すと、Claude Code が Keychain の認証の項目の名前を変え、ログインが見えなくなります）`,
    };
  }
  return { dir: value };
}

// thread の claude を起動するコマンドの前に置く環境。project が設定フォルダを持つなら、env で CLAUDE_CONFIG_DIR を付けてから
// claude を exec させる（hc run は呼び出し元の環境変数を子に渡さない）。前面のプロセスは claude になる。持たなければ空。
// project.json を読めなければ投げる
export function configEnvOf(projectDir: string): string[] {
  const dir = claudeConfigDirOf(projectDir);
  return dir === "" ? [] : ["env", `CLAUDE_CONFIG_DIR=${dir}`];
}

// 起動するプログラムに付ける・外す CLAUDE_CONFIG_DIR（launch.ts の AgentLaunch の setEnv・unsetEnv）。<フォルダ> が空なら外す
// （既定のアカウント）。外すのは setClaudeConfigDir と同じく、起動する terminal から受け継いだ値で別のアカウントを使わないため
export function configDirEnvOf(dir: string): { setEnv: [string, string][]; unsetEnv: string[] } {
  return dir === "" ? { setEnv: [], unsetEnv: ["CLAUDE_CONFIG_DIR"] } : { setEnv: [["CLAUDE_CONFIG_DIR", dir]], unsetEnv: [] };
}
