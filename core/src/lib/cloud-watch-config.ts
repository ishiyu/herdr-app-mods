// クラウドのセッション（claude.ai の自動実装など）の知らせの常駐（bin/cloud-watch.mjs）が読む先と、Workers（cloud-session-hub）の URL の
// 手元の設定と、Workers の手元用のトークンを入れた Keychain のサービス名。open（常駐を起動するか）・pr-watch（マージ・close を
// Workers に書くか）・常駐（読む先と Workers の URL）の 3 つが同じ読み方で決めるよう、ここの関数だけを使う。読み方は、bash の
// open・pr-watch が使っていた _lib.sh の cloud_watch_source・cloud_hub_url（使い手が無くなって消した）と同じにしてある。
// XDG_CONFIG_HOME を見るのは、テストに手元のファイルを読ませないため。bash の ${X:-…} と同じく空なら既定に戻す。
// 呼ぶたびに環境から決める（単体テストが 1 つのプロセスで置き場を替えるため）
import { readFileSync } from "node:fs";
import { isFileOrThrow } from "./project-config.ts";
import { trimEndSpaces, trimStartSpaces } from "./text.ts";

export type CloudWatchSource = "github" | "workers";

// Workers の手元用のトークンを入れた Keychain のサービス名。pr-watch と常駐（cloud-watch/workers.ts）が security で読む
export const CLOUD_HUB_KEYCHAIN = "cloud-session-hub";

function configHome(): string {
  return process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`;
}

// 読む先を選ぶ設定。「SOURCE=github|workers」の行（user が手で書く。無ければ github）。github はクラウドの自動実装が GitHub に残す
// ラベルと PR を読み、Workers を使わない。workers は Workers から出来事を受け、pr-watch もマージ・close を Workers に書く
export function cloudWatchConfigFile(): string {
  return `${configHome()}/local-projects/cloud-watch.conf`;
}

// Workers の設定。「URL=https://<host>」の 1 行（user が手で書く）。dot-claude の fire-impl-routine.sh と bin/cloud-watch.mjs も
// 同じ場所を読む
export function cloudHubConfigFile(): string {
  return `${configHome()}/cloud-session-hub/config`;
}

// ファイルの行（bash の while read と同じく \n で分ける）。ファイルが無ければ空。読めなければ理由を stderr に出して null
function linesOf(path: string): string[] | null {
  try {
    return isFileOrThrow(path) ? readFileSync(path, "utf8").split("\n") : [];
  } catch (e) {
    console.error(`${path} を読めません: ${(e as Error).message}`);
    return null;
  }
}

// 読む先。各行の先頭の空白を除いて SOURCE= で始まる最後の行の値の前後の空白を除いたもので、空なら github。
// 値が決めた形でない・設定を読めなければ、理由を stderr に出して null
export function cloudWatchSource(): CloudWatchSource | null {
  const file = cloudWatchConfigFile();
  const lines = linesOf(file);
  if (lines === null) return null;
  let value = "";
  for (const raw of lines) {
    const line = trimStartSpaces(raw);
    if (line.startsWith("SOURCE=")) value = line.slice("SOURCE=".length);
  }
  value = trimEndSpaces(trimStartSpaces(value));
  if (value === "") return "github";
  if (value === "github" || value === "workers") return value;
  console.error(`${file} の SOURCE= は github か workers: '${value}'`);
  return null;
}

// Workers の URL。URL= で始まる最後の行の値から、末尾の / を 1 つ除いたもの。設定が無い・値が空なら null。
// 設定を読めなければ、理由を stderr に出して null
export function cloudHubUrl(): string | null {
  const lines = linesOf(cloudHubConfigFile());
  if (lines === null) return null;
  let url = "";
  for (const line of lines) {
    if (line.startsWith("URL=")) url = line.slice("URL=".length);
  }
  if (url.endsWith("/")) url = url.slice(0, -1);
  return url === "" ? null : url;
}
