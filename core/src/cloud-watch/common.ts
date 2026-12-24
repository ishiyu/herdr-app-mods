// クラウドのセッションの知らせの常駐（bin/cloud-watch.ts）の、読む先（GitHub・Workers）に依らない部品。
// 読む先（SOURCE=）と Workers の URL の読み方は lib/cloud-watch-config.ts（open と pr-watch も同じ関数で読む）。ここは常駐だけが
// 使う判定の時間（POLL_SEC など）を同じ cloud-watch.conf から読む。
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CloudWatchSource, cloudWatchConfigFile, cloudWatchSource } from "../lib/cloud-watch-config.ts";

// 判定の時間の既定値。NO_START は Workers のタイマー（NO_START_SEC 900）と同じ。NO_END は、implflow の打ち切り（2 時間）と
// PR を作るまでの時間に余裕を足した。GitHub には途中経過が残らないので、セッションごと死んだときはこれで気付く
export const DEFAULTS = { SOURCE: "github" as CloudWatchSource, POLL_SEC: 90, NO_START_MIN: 15, NO_END_MIN: 180, GIVE_UP_MIN: 1440 };
export type WatchConfig = typeof DEFAULTS;
const NUMERIC = ["POLL_SEC", "NO_START_MIN", "NO_END_MIN", "GIVE_UP_MIN"] as const;

// 判定の時間の KEY=VALUE の行を読む。行頭の空白は除き、# で始まる行と空行は飛ばす。同じ名前が 2 回あれば後ろを使い、値の前後の
// 空白を除く。名前と = の間の空白は許さない
function readKeyValues(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.trimStart();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    out[line.slice(0, eq)] = line.slice(eq + 1).trim();
  }
  return out;
}

// cloud-watch.conf の読む先と判定の時間。値が決めた形でなければ投げる（読み違えた設定で黙って動かさない）。読む先の誤りの理由は
// cloudWatchSource が先に stderr に出す
export function readWatchConfig(): WatchConfig {
  const file = cloudWatchConfigFile();
  const source = cloudWatchSource();
  if (source === null) throw new Error(`${file} の SOURCE= を読めないか、決めた値でない`);
  const raw = readKeyValues(file);
  const config = { ...DEFAULTS, SOURCE: source };
  for (const key of NUMERIC) {
    const value = raw[key];
    if (value === undefined || value === "") continue;
    if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`${file} の ${key}= は 1 以上の整数: '${value}'`);
    config[key] = Number(value);
  }
  return config;
}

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
