// クラウドのセッションの知らせの手元の設定（読む先と判定の時間の cloud-watch.conf、Workers の URL の config）と、Workers の手元用の
// トークンを入れた Keychain のサービス名。_lib.sh の CLOUD_WATCH_CONFIG・CLOUD_HUB_CONFIG・cloud_watch_source・cloud_hub_url の写しで、
// bash の open が使うので bash の側も残る。変えるときは両方を直す。知らせの常駐（bin/cloud-watch.ts）と pr-watch が使う。
// Workers の URL の読み方だけは cloud_hub_url と細部が違う（こちらは行頭と値の前後の空白を除き、# の行を飛ばす）
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// XDG_CONFIG_HOME を見るのは、テストに手元のファイルを読ませないため
const CONFIG_HOME = (): string => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
// 読む先と判定の時間を選ぶ手元の設定。plugin にも対象の repo にも書かない（人ごと・Mac ごとに選ぶため）
export const WATCH_CONFIG = (): string => join(CONFIG_HOME(), "local-projects", "cloud-watch.conf");
// Workers（cloud-session-hub）の URL。dot-claude の fire-impl-routine.sh も同じ場所を読む
export const HUB_CONFIG = (): string => join(CONFIG_HOME(), "cloud-session-hub", "config");
// Keychain のサービス名
export const CLOUD_HUB_KEYCHAIN = "cloud-session-hub";

export const SOURCES = ["github", "workers"] as const;
export type CloudWatchSource = (typeof SOURCES)[number];
// 判定の時間の既定値。NO_START は Workers のタイマー（NO_START_SEC 900）と同じ。NO_END は、implflow の打ち切り（2 時間）と
// PR を作るまでの時間に余裕を足した。GitHub には途中経過が残らないので、セッションごと死んだときはこれで気付く
export const DEFAULTS = { SOURCE: "github" as CloudWatchSource, POLL_SEC: 90, NO_START_MIN: 15, NO_END_MIN: 180, GIVE_UP_MIN: 1440 };
export type WatchConfig = typeof DEFAULTS;
const NUMERIC = ["POLL_SEC", "NO_START_MIN", "NO_END_MIN", "GIVE_UP_MIN"] as const;

// KEY=VALUE の行を読む。行頭の空白は除き、# で始まる行と空行は飛ばす。同じ名前が 2 回あれば後ろを使い、値の前後の空白を除く。
// 名前と = の間の空白は許さない（_lib.sh の cloud_watch_source と同じ読み方にする）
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

const isSource = (value: string): value is CloudWatchSource => (SOURCES as readonly string[]).includes(value);

// 読む先。SOURCE= が無い・空なら github。値が決めた形でなければ投げる。SOURCE= だけを見る（pr-watch は、判定の時間の誤りでは
// Workers への書き込みをやめない）
export function readCloudWatchSource(): CloudWatchSource {
  const file = WATCH_CONFIG();
  const value = readKeyValues(file).SOURCE ?? "";
  if (value === "") return DEFAULTS.SOURCE;
  if (!isSource(value)) throw new Error(`${file} の SOURCE= は ${SOURCES.join(" か ")}: '${value}'`);
  return value;
}

// cloud-watch.conf を読む。値が決めた形でなければ投げる（読み違えた設定で黙って動かさない）
export function readWatchConfig(): WatchConfig {
  const file = WATCH_CONFIG();
  const raw = readKeyValues(file);
  const config = { ...DEFAULTS, SOURCE: readCloudWatchSource() };
  for (const key of NUMERIC) {
    const value = raw[key];
    if (value === undefined || value === "") continue;
    if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`${file} の ${key}= は 1 以上の整数: '${value}'`);
    config[key] = Number(value);
  }
  return config;
}

// Workers の URL（末尾の / を除く）。無ければ空
export function readCloudHubUrl(): string {
  return (readKeyValues(HUB_CONFIG()).URL ?? "").replace(/\/$/, "");
}
