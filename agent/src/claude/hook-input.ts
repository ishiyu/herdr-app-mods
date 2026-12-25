// claude が hook に stdin で渡す JSON の読み方。thread の claude の hook（hooks/prompt-submitted.ts・turn-stopped-judge.ts）が使う
import { readFileSync } from "node:fs";
import { jqRawOrEmpty } from "../../../core/src/lib/agent-api.ts";

export type HookInput = Record<string, unknown>;

// stdin の JSON を読む。JSON のオブジェクトでなければ投げる（jq の .<名前> と同じく失敗にする）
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

// claude が hook に渡す、claude を起動したフォルダ。thread では thread のフォルダ。無ければ投げる
export function claudeProjectDir(): string {
  const dir = process.env.CLAUDE_PROJECT_DIR ?? "";
  if (dir === "") throw new Error("CLAUDE_PROJECT_DIR がありません（claude の hook として動かしてください）");
  return dir;
}

// hook の入力に会話の記録のパスが無いとき、user に見せる文に入れる語
export const MISSING_TRANSCRIPT = "hook の入力に transcript_path が無い";

// UserPromptSubmit の hook の入力。prompt に入力の本文、prompt_id に入力の id（会話の記録の promptId と同じ）、transcript_path に
// 会話の記録のパス。hook はその入力を記録に書く前に動く（2.1.355 で実測）。無い欄は空
export function readPromptSubmittedInput(): { dir: string; prompt: string; promptId: string; transcript: string } {
  const dir = claudeProjectDir();
  const input = readHookInput();
  return {
    dir,
    prompt: hookField(input, "prompt"),
    promptId: hookField(input, "prompt_id"),
    transcript: hookField(input, "transcript_path"),
  };
}

// Stop の hook の入力。transcript_path に会話の記録のパス、last_assistant_message にターンの最後の返事の文、prompt_id にターンの
// 入力の id（Claude Code 2.1.337 で実測）。無い欄は空
export function readTurnStoppedInput(): { dir: string; transcript: string; lastMessage: string; promptId: string } {
  const dir = claudeProjectDir();
  const input = readHookInput();
  return {
    dir,
    transcript: hookField(input, "transcript_path"),
    lastMessage: hookField(input, "last_assistant_message"),
    promptId: hookField(input, "prompt_id"),
  };
}
