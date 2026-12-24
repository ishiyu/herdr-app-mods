// クラウドのセッションの知らせの常駐（bin/cloud-watch.mjs）の、読む先（GitHub・Workers）に依らない部品。
// 設定の読み方は bin/_lib.sh の cloud_watch_source と同じにする（pr-watch は bash で、open は lib/cloud-watch-config.ts で同じファイルを読む）。
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CONFIG_HOME = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
// 読む先と判定の時間を選ぶ手元の設定。plugin にも対象の repo にも書かない（人ごと・Mac ごとに選ぶため）
export const WATCH_CONFIG = () => join(CONFIG_HOME(), "local-projects", "cloud-watch.conf");
// Workers（cloud-session-hub）の URL。dot-claude の fire-impl-routine.sh も同じ場所を読む
export const HUB_CONFIG = () => join(CONFIG_HOME(), "cloud-session-hub", "config");

export const SOURCES = ["github", "workers"];
// 判定の時間の既定値。NO_START は Workers のタイマー（NO_START_SEC 900）と同じ。NO_END は、implflow の打ち切り（2 時間）と
// PR を作るまでの時間に余裕を足した。GitHub には途中経過が残らないので、セッションごと死んだときはこれで気付く
export const DEFAULTS = { SOURCE: "github", POLL_SEC: 90, NO_START_MIN: 15, NO_END_MIN: 180, GIVE_UP_MIN: 1440 };
const NUMERIC = ["POLL_SEC", "NO_START_MIN", "NO_END_MIN", "GIVE_UP_MIN"];

export const log = (msg) => console.error(`${new Date().toLocaleTimeString("ja-JP", { hour12: false })} ${msg}`);

// KEY=VALUE の行を読む。行頭の空白は除き、# で始まる行と空行は飛ばす。同じ名前が 2 回あれば後ろを使い、値の前後の空白を除く。
// 名前と = の間の空白は許さない（bin/_lib.sh の cloud_watch_source と同じ読み方にする）
function readKeyValues(file) {
  const out = {};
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

// cloud-watch.conf を読む。値が決めた形でなければ投げる（読み違えた設定で黙って動かさない）
export function readWatchConfig() {
  const file = WATCH_CONFIG();
  const raw = readKeyValues(file);
  const config = { ...DEFAULTS };
  if (raw.SOURCE !== undefined && raw.SOURCE !== "") {
    if (!SOURCES.includes(raw.SOURCE)) throw new Error(`${file} の SOURCE= は ${SOURCES.join(" か ")}: '${raw.SOURCE}'`);
    config.SOURCE = raw.SOURCE;
  }
  for (const key of NUMERIC) {
    if (raw[key] === undefined || raw[key] === "") continue;
    if (!/^[1-9][0-9]*$/.test(raw[key])) throw new Error(`${file} の ${key}= は 1 以上の整数: '${raw[key]}'`);
    config[key] = Number(raw[key]);
  }
  return config;
}

// Workers の URL（末尾の / を除く）。無ければ空
export function readHubUrl() {
  return (readKeyValues(HUB_CONFIG()).URL ?? "").replace(/\/$/, "");
}

export function writeAtomic(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

// cloud-sessions.jsonl（自動実装を呼んだ fire-impl-routine.sh が 1 行ずつ足す）の行。読めない行は飛ばす
export function readSessions(file) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && typeof rec.session === "string" && rec.session) out.push(rec);
    } catch {
      log(`${file} の読めない行を飛ばしました: ${line.slice(0, 120)}`);
    }
  }
  return out;
}

// 1 回の知らせに載せる件数の上限。超えたら件数と最後の分だけを載せる
const NOTE_MAX = 10;
export function capNotes(notes) {
  if (notes.length <= NOTE_MAX) return notes;
  return [`知らせが ${notes.length} 件たまっていたので最後の ${NOTE_MAX} 件を伝える`, ...notes.slice(-NOTE_MAX)];
}

// bin/cloud-notice に知らせを渡し、終了コードで解決する（0 送った、1 送れずに残した、それ以外は残すこともできなかった。
// 起動できなければ -1）。知らせを渡さなければ、残っている知らせだけを送り直させる
export function runCloudNotice(bin, projectDir, notes) {
  return new Promise((resolve) => {
    const child = spawn(join(bin, "cloud-notice"), [projectDir, ...notes], { stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", (e) => {
      log(`cloud-notice を起動できません: ${e.message}`);
      resolve(-1);
    });
    child.on("exit", (code) => resolve(code ?? -1));
  });
}
