// クラウドのセッションの知らせの常駐（bin/cloud-watch.ts）の、読む先（GitHub・Workers）に依らない部品。
// 設定の読み方は lib/cloud-watch-config.ts にある（pr-watch も同じ設定を読む）。
import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const log = (msg: string): void => console.error(`${new Date().toLocaleTimeString("ja-JP", { hour12: false })} ${msg}`);

export function writeAtomic(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

// cloud-sessions.jsonl の 1 行。fire-impl-routine.sh が書く欄のうち、session だけは必ずある（ほかは github.ts が形を確かめる）
export type SessionRecord = { session: string; kind?: unknown; repo?: unknown; issue?: unknown; fired_at?: unknown };

// cloud-sessions.jsonl（自動実装を呼んだ fire-impl-routine.sh が 1 行ずつ足す）の行。読めない行は飛ばす
export function readSessions(file: string): SessionRecord[] {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: SessionRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec: unknown = JSON.parse(line);
      if (rec && typeof (rec as SessionRecord).session === "string" && (rec as SessionRecord).session) out.push(rec as SessionRecord);
    } catch {
      log(`${file} の読めない行を飛ばしました: ${line.slice(0, 120)}`);
    }
  }
  return out;
}

// 1 回の知らせに載せる件数の上限。超えたら件数と最後の分だけを載せる
const NOTE_MAX = 10;
export function capNotes(notes: string[]): string[] {
  if (notes.length <= NOTE_MAX) return notes;
  return [`知らせが ${notes.length} 件たまっていたので最後の ${NOTE_MAX} 件を伝える`, ...notes.slice(-NOTE_MAX)];
}

// bin/cloud-notice に知らせを渡し、終了コードで解決する（0 送った、1 送れずに残した、それ以外は残すこともできなかった。
// 起動できなければ -1）。知らせを渡さなければ、残っている知らせだけを送り直させる
export function runCloudNotice(bin: string, projectDir: string, notes: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(join(bin, "cloud-notice"), [projectDir, ...notes], { stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", (e) => {
      log(`cloud-notice を起動できません: ${e.message}`);
      resolve(-1);
    });
    child.on("exit", (code) => resolve(code ?? -1));
  });
}
