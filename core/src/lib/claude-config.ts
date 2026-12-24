// project の Claude の設定フォルダ（アカウント）。_lib.sh の claude_config_dir_of・use_claude_config_of の写しで、bash のコマンド
// （message・launch_thread など）が使うので bash の側も残る。変えるときは両方を直す。
// 既定のアカウントに CLAUDE_CONFIG_DIR を付けない理由は _lib.sh の claude_config_dir_of の説明のとおり
import { jqRawOrEmpty } from "./jq.ts";
import { readProjectConfig } from "./project-config.ts";

// project.json の claudeConfigDir（bin/open の --config-dir が書く）。欄が無ければ空で、既定のアカウントを表す。
// project.json を読めなければ投げる
export function claudeConfigDirOf(projectDir: string): string {
  return jqRawOrEmpty(readProjectConfig(`${projectDir}/project.json`).claudeConfigDir);
}

// project が設定フォルダを持つなら、このコマンドと子の環境の CLAUDE_CONFIG_DIR にする。会話の記録（transcript.ts の transcriptOf）を
// project の claude が書くフォルダで引き、子のコマンドを同じアカウントで動かすため。持たない project では環境に触れない
export function useClaudeConfigOf(projectDir: string): void {
  const dir = claudeConfigDirOf(projectDir);
  if (dir !== "") process.env.CLAUDE_CONFIG_DIR = dir;
}
