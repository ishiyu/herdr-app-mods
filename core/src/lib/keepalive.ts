// 見張り（bin/watch）が coordinator の、補助（bin/thread-keepalive）が報告した thread の prompt cache を、切れる前に延ばすときの
// 共通の決まり。延ばす時間帯の設定、送ってよい時刻の幅、最後の要求の cache の寿命、延ばした・延ばさなかったことの記録
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { localStampWithOffset } from "./clock.ts";
import { isFileOrThrow } from "./project-config.ts";
import { firstLineOf } from "./report-mark.ts";
import { mainLines } from "./transcript.ts";

// 最後の応答からこの分数がたったら延ばす。LATEST_MIN 分を過ぎたら送らない（切れているかもしれず、送ると受けたターンが会話の
// 全体を書き直す）。cache の寿命は最後の要求の開始から 1 時間で、応答の行の時刻は要求の開始より最大 4 分半ほど遅い
// （transcript.ts の lastApiCallEpoch）
export const IDLE_MIN = 50;
export const LATEST_MIN = 55;

// 延ばす時間帯。曜日は 1（月）〜7（日）で両端を含み、時刻は HHMM の数で終わりを含まない（24:00 は 2400）
export type Hours = { fromDay: number; toDay: number; from: number; to: number };

// 延ばす時間帯の設定を読んだ結果
//   hours    この時間帯に延ばす（設定が無ければ既定の時間帯）
//   off      延ばさない（記録もしない）
//   invalid  書式が違う（延ばさず、理由を記録に残す）
export type KeepaliveHours = { kind: "hours"; hours: Hours } | { kind: "off" } | { kind: "invalid" };

// user が決めた営業時間（平日 9〜21 時）。祝日は考えない
const DEFAULT_HOURS: Hours = { fromDay: 1, toDay: 5, from: 900, to: 2100 };

// 延ばす時間帯の設定のファイル（user が手で書く。無くてもよい）。XDG_CONFIG_HOME を見るのは、テストに手元のファイルを読ませないため
export function keepaliveHoursFile(): string {
  return `${process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`}/local-projects/coordinator-keepalive.txt`;
}

// 設定は「<曜日の範囲> <時刻の範囲>」（例 1-5 09:00-21:00）か off の 1 行。# から後ろと空の行は読まない。意味のある行が無い・
// 2 行以上ある・欄が多いものは書式違い
export function keepaliveHours(): KeepaliveHours {
  const file = keepaliveHoursFile();
  if (!isFileOrThrow(file)) return { kind: "hours", hours: DEFAULT_HOURS };
  let result: KeepaliveHours | null = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const fields = line.split("#")[0].trim().split(/[ \t]+/).filter((field) => field !== "");
    if (fields.length === 0) continue;
    if (result !== null || fields.length > 2) return { kind: "invalid" };
    const [days, times] = fields;
    if (days === "off" && times === undefined) {
      result = { kind: "off" };
      continue;
    }
    const dayRange = /^([1-7])-([1-7])$/.exec(days);
    const timeRange = /^([0-2][0-9]):([0-5][0-9])-([0-2][0-9]):([0-5][0-9])$/.exec(times ?? "");
    if (dayRange === null || timeRange === null) return { kind: "invalid" };
    result = {
      kind: "hours",
      hours: {
        fromDay: Number(dayRange[1]),
        toDay: Number(dayRange[2]),
        from: Number(timeRange[1] + timeRange[2]),
        to: Number(timeRange[3] + timeRange[4]),
      },
    };
  }
  return result ?? { kind: "invalid" };
}

// <時間帯> が <曜日>（1〜7）の <時刻>（HHMM の数）を含むか
export function hoursCover(hours: Hours, weekday: number, hhmm: number): boolean {
  return hours.fromDay <= weekday && weekday <= hours.toDay && hours.from <= hhmm && hhmm < hours.to;
}

// <epoch 秒> の手元の時刻（TZ に従う）の曜日（1〜7。日曜は 7）と時刻（HHMM の数）。hoursCover に渡す
export function weekdayHhmmAt(epochSec: number): { weekday: number; hhmm: number } {
  const date = new Date(epochSec * 1000);
  return { weekday: date.getDay() === 0 ? 7 : date.getDay(), hhmm: date.getHours() * 100 + date.getMinutes() };
}

// 会話の最後の要求の cache の寿命（最後の api-request の行の cacheControl の最後の ttl。読めなければ unknown）と、最後の応答が
// API のエラーか。利用枠を超えて usage credits を使う間は寿命が 5m になり、延ばす入力を送る前に切れている。利用枠の上限などで
// 断られている間は、送っても断られる。記録を読めなければ null
export function lastRequestCacheOf(transcript: string): { ttl: string; apiError: boolean } | null {
  let buffer: Buffer;
  try {
    buffer = readFileSync(transcript);
  } catch {
    return null;
  }
  const lines = mainLines(buffer, ['"type":"assistant"', '"type":"api-request"'], 50);
  const request = lines.filter((line) => line.type === "api-request").at(-1);
  const answer = lines.filter((line) => line.type === "assistant").at(-1);
  const controls = request?.cacheControl;
  const ttls = (Array.isArray(controls) ? controls : controls !== null && typeof controls === "object" ? Object.values(controls) : []).map(
    (control) => (control as { value?: { ttl?: unknown } } | null)?.value?.ttl ?? null,
  );
  const ttl = ttls.at(-1);
  return {
    ttl: ttl === undefined || ttl === null || ttl === false ? "unknown" : typeof ttl === "string" ? ttl : JSON.stringify(ttl),
    apiError: answer?.isApiErrorMessage === true,
  };
}

// いま扱っている機会（会話と最後の応答の組）の状態を置くファイル（coordinator は project の、thread は threads/<id>/ の
// keepalive-state）の中身は「<会話の id> <最後の応答の epoch 秒> <状態>」の 1 行で、状態は decided（記録に残した）か
// waiting-<理由>（送れずに次の周期で見直す）。古いコードの見張り（bash）とも共有するので形を変えない。
// <ファイル> の状態。別の機会のもの・無いときは空
export function keepaliveStateOf(file: string, session: string, last: number): string {
  const [recordedSession = "", recordedLast = "", ...state] = firstLineOf(file).split(/[ \t]+/);
  return recordedSession === session && recordedLast === String(last) ? state.join(" ") : "";
}

export function writeKeepaliveState(file: string, session: string, last: number, state: string): void {
  writeFileSync(file, `${session} ${last} ${state}\n`);
}

// 時間帯を見る時刻。LATEST_MIN 分を過ぎてから初めて見た機会は、逃した時刻（最後の応答から IDLE_MIN 分）で見る
export function hoursCheckEpoch(idleMin: number, last: number, now: number): number {
  return idleMin >= LATEST_MIN ? last + IDLE_MIN * 60 : now;
}

// LATEST_MIN 分を過ぎても送れなかった機会を記録に残す理由。最後に送れなかった理由（waiting-<理由>）、無ければ late
export function missedReason(state: string): string {
  return state.startsWith("waiting-") ? state.slice("waiting-".length) : "late";
}

// 延ばした・延ばさなかったことを、project の keepalive.log に 1 行足す。効果を後で数えるため、cache が切れそうになった機会
// （会話と最後の応答の組）ごとに 1 行にする。列はタブ区切りで、時刻・project の名前・結果（sent / skipped）・理由・最後の応答から
// の分・context・会話の id・相手（coordinator か thread の id）
export function keepaliveLog(
  projectDir: string,
  entry: { result: "sent" | "skipped"; reason: string; minutes: number; tokens: number; session: string; target: string },
): void {
  const name = projectDir.slice(projectDir.lastIndexOf("/") + 1);
  const columns = [localStampWithOffset(new Date()), name, entry.result, entry.reason, entry.minutes, entry.tokens, entry.session, entry.target];
  appendFileSync(`${projectDir}/keepalive.log`, `${columns.join("\t")}\n`);
}
