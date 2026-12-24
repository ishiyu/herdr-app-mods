// claude が hook に stdin で渡す JSON の読み方。thread の claude の hook（prompt-submitted・turn-stopped-judge）が使う
import { readFileSync } from "node:fs";
import { jqRawOrEmpty } from "./jq.ts";

export type HookInput = Record<string, unknown>;

// stdin の JSON を読む。JSON のオブジェクトでなければ投げる（bash の版の jq の .<名前> と同じく失敗にする）
export function readHookInput(): HookInput {
  const value: unknown = JSON.parse(readFileSync(0, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`hook の入力が JSON のオブジェクトではありません: ${JSON.stringify(value).slice(0, 200)}`);
  }
  return value as HookInput;
}

// jq -r '.<名前> // empty' と同じ
export function hookField(input: HookInput, name: string): string {
  return jqRawOrEmpty(input[name]);
}

// claude が hook に渡す、claude を起動したフォルダ。thread では thread のフォルダ。無ければ投げる（bash の版の ${CLAUDE_PROJECT_DIR:?}）
export function claudeProjectDir(): string {
  const dir = process.env.CLAUDE_PROJECT_DIR ?? "";
  if (dir === "") throw new Error("CLAUDE_PROJECT_DIR がありません（claude の hook として動かしてください）");
  return dir;
}
