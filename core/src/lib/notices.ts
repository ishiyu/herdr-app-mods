// 見張り（pr-watch・cloud-notice）が coordinator に送れた知らせの記録 <project>/notices.jsonl。1 件 1 行の
// {"at":"<utcStamp>","kind":"pr"|"cloud","text":"<知らせの 1 件>"}。status が「前回からの見張りの知らせ」に読む。
// 知らせは status.json に残らないので、送れた後に足して後から見直せるようにする。消さずに増え続ける（片付けはまだ作らない）
import { appendFileSync } from "node:fs";
import { parseUtcStamp, utcStamp } from "./clock.ts";

export const NOTICES_FILE = "notices.jsonl";

export type NoticeKind = "pr" | "cloud";
export type Notice = { at: Date; kind: NoticeKind; text: string };

// 送れた知らせを 1 件 1 行で足す。足せなくても知らせは送れているので、理由を stderr に 1 行出すだけにし、呼び出し側の
// 終了コード・*-pending の扱いを変えない（cloud-notice の 0/1/2 の意味を守る）。足せたら true
export function appendNotices(projectDir: string, kind: NoticeKind, notes: readonly string[], now: Date): boolean {
  const at = utcStamp(now);
  const lines = notes.map((text) => `${JSON.stringify({ at, kind, text })}\n`).join("");
  try {
    // 1 回の書き込みにまとめ、同時に足す相手と行が混ざらないようにする
    appendFileSync(`${projectDir}/${NOTICES_FILE}`, lines);
    return true;
  } catch (e) {
    console.error(`送った知らせを ${projectDir}/${NOTICES_FILE} に記録できませんでした: ${(e as Error).message}`);
    return false;
  }
}

// notices.jsonl の中身を、書いた順のまま読む。読めない行があれば、何行目かを添えて投げる（飛ばすと知らせを黙って落とす）
export function parseNotices(text: string): Notice[] {
  const notices: Notice[] = [];
  text.split("\n").forEach((line, i) => {
    if (line === "") return;
    // JSON でない・欄が欠けた・at が utcStamp の形でない行を、どれも同じ「読めない行」にする
    try {
      const value = JSON.parse(line) as { at?: unknown; kind?: unknown; text?: unknown } | null;
      if (typeof value?.at !== "string" || (value.kind !== "pr" && value.kind !== "cloud") || typeof value.text !== "string") {
        throw new Error("欄の形が違います");
      }
      notices.push({ at: parseUtcStamp(value.at), kind: value.kind, text: value.text });
    } catch {
      throw new Error(`${NOTICES_FILE} の ${i + 1} 行目を読めません`);
    }
  });
  return notices;
}
