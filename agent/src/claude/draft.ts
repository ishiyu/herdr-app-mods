// claude の入力欄の退避（Ctrl+S。chat:stash）のキー。書きかけを退避してから送る手順は中核（core/src/lib/agent/draft-send.ts）が組み立てる
import { hostKeys } from "../../../core/src/lib/agent-api.ts";
import { inputBoxStashed, screenOf } from "./input-box.ts";

export const STASH_KEY = "ctrl+s";

// Ctrl+S を押し、画面を読み直して、入力欄の中身が退避されたかを返す。中身が人の書きかけなら退避され、claude が出した次の入力の
// 候補なら何も起きない（2.1.327 で確認）
//   failed      押せなかった
//   unread      押した後の画面が読めない
//   stashed     退避の印が出た（書きかけだった）
//   suggestion  印が出ない（候補だった）
export function pressStash(terminal: string): "failed" | "unread" | "stashed" | "suggestion" {
  if (!hostKeys(terminal, STASH_KEY).ok) return "failed";
  const screen = screenOf(terminal);
  if (screen === null) return "unread";
  return inputBoxStashed(screen) ? "stashed" : "suggestion";
}
