// Claude Code の auto-memory の索引の置き場。thread は起動で auto-memory を切るので、prompt にパスを書いて要る場面で読ませる
// （bin/render-prompt.ts の {repo_memory_index}）
import { isFileOrThrow } from "../../../core/src/lib/agent-api.ts";
import { configDirInUse } from "./config-dir.ts";

// Claude Code が auto-memory の索引を置くフォルダの名前。元の checkout のパスの英数字以外を、1 字（コードポイント）ずつ - にする
export function memoryDirNameOf(checkout: string): string {
  return checkout.replace(/[^0-9A-Za-z]/gu, "-");
}

// repo の元の checkout（<checkout>）の auto-memory の索引のパス。索引が無ければ null
export function autoMemoryIndexOf(checkout: string): string | null {
  const index = `${configDirInUse()}/projects/${memoryDirNameOf(checkout)}/memory/MEMORY.md`;
  return isFileOrThrow(index) ? index : null;
}
