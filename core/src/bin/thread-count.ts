// thread の起動本数を、JST の日ごと × project ごとに数えて出す。coordinator が /pj:dashboard-thread-count で呼ぶ。
// 数えるのは全 project（projects と同じ探し方。lib/find-projects.ts）の threads/<id>/thread.json と
// threads/.deleted/<id>/thread.json の startedAt（UTC）。片付けた thread（.deleted）も数え、両方にある id は 1 本にする。
// startedAt が無い・読めない thread は日を推定せず、本数だけを別に出す。
// 出力は coordinator の入力に入るので短くする（期間に起動の無い project の列は出さない）。
// 入口は拡張子の無い thread-count（coordinator の許可の規則 Bash(<bin>/thread-count *) がパスを名前で指すため）で、import されたら動く。
//
// usage: thread-count <自分の project のフォルダ> [日数]
//   日数  表に出す直近の日数（今日を含む。既定 14、1〜366。行の日付は月日だけなので 1 年までにする）
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { usage } from "../lib/cli.ts";
import { findProjects, ghqRoots } from "../lib/find-projects.ts";
import { isDirectory, isReachableFile, visibleNames } from "../lib/fs-glob.ts";
import { compareCodePoints } from "../lib/jq.ts";
import { isFileOrThrow } from "../lib/project-config.ts";

const DAY = 86400;
// JST は UTC+9 で夏時間が無い。UTC の秒に 9 時間を足して UTC として読めば JST の暦になる
const JST_OFFSET = 9 * 3600;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const THREAD_FILE = /^(\.deleted\/)?(t[0-9]+)\/thread\.json$/;

type Thread = { startedAt: unknown; model: unknown; supersededBy: unknown };
type ProjectRecord =
  | { dir: string; name: string; threads: Map<string, Thread> }
  | { dir: string; name: string; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 読めない・JSON として読めないときは、threads/ からの相対パスを頭に付けた 1 行の理由で投げる
function readJson(threadsDir: string, rel: string): unknown {
  try {
    return JSON.parse(readFileSync(`${threadsDir}/${rel}`, "utf8"));
  } catch (e) {
    throw new Error(`${rel}: ${(e as Error).message.split("\n")[0]}`);
  }
}

// project の thread。ファイルが 1 つでも読めなければ投げる（その project 全体を数えない）。名前が t<番号> でない t* のファイルも
// 読む。threads/ と .deleted/ の両方にある id は threads/ の側を使う。ask で作った質問だけの行（kind が question）は
// claude を起動していないので数えない
function readProject(dir: string): ProjectRecord {
  const threadsDir = `${dir}/threads`;
  const config = readJson(threadsDir, "../project.json");
  const name = isObject(config) && typeof config.name === "string" && config.name !== "" ? config.name : basename(dir);
  const files = [
    ...readdirSync(threadsDir)
      .filter((id) => id.startsWith("t"))
      .sort(compareCodePoints)
      .map((id) => `${id}/thread.json`),
    ...visibleNames(`${threadsDir}/.deleted`)
      .filter((id) => id.startsWith("t"))
      .sort(compareCodePoints)
      .map((id) => `.deleted/${id}/thread.json`),
  ].filter((rel) => isReachableFile(`${threadsDir}/${rel}`));
  const threads = new Map<string, Thread>();
  for (const rel of files) {
    const thread = readJson(threadsDir, rel);
    const match = THREAD_FILE.exec(rel);
    if (match === null) continue;
    const [, deleted, id] = match;
    if ((deleted !== undefined && threads.has(id)) || (isObject(thread) && thread.kind === "question")) continue;
    threads.set(
      id,
      isObject(thread)
        ? { startedAt: thread.startedAt, model: thread.model, supersededBy: thread.supersededBy }
        : { startedAt: undefined, model: undefined, supersededBy: undefined },
    );
  }
  return { dir, name, threads };
}

// 片付け（cleanup）が thread のフォルダを .deleted/ へ移すのと重なると、並べた後にファイルが消えて読めない。もう一度だけ読む。
// それでも読めなければ（壊れた thread.json など）、その project を数えずに 2 回目の理由を出す
function readProjectOnceMore(dir: string): ProjectRecord {
  try {
    return readProject(dir);
  } catch {
    try {
      return readProject(dir);
    } catch (e) {
      return { dir, name: basename(dir), error: (e as Error).message.split("\n")[0] };
    }
  }
}

// startedAt（UTC）の epoch 秒。小数秒を落とした後が YYYY-MM-DDTHH:MM:SSZ の形でなければ null
function epochOf(startedAt: unknown): number | null {
  if (typeof startedAt !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(startedAt.replace(/\.[0-9]+Z$/, "Z"));
  if (m === null) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
// 以下の日時は JST にずらした epoch 秒を受け取り、UTC として読む
const dateOf = (t: number) => new Date(t * 1000);
const dayLabel = (t: number) =>
  `${pad2(dateOf(t).getUTCMonth() + 1)}-${pad2(dateOf(t).getUTCDate())}(${WEEKDAYS[dateOf(t).getUTCDay()]})`;
const dateLabel = (t: number) => `${dateOf(t).getUTCFullYear()}-${pad2(dateOf(t).getUTCMonth() + 1)}-${pad2(dateOf(t).getUTCDate())}`;
const timeLabel = (t: number) => `${pad2(dateOf(t).getUTCHours())}:${pad2(dateOf(t).getUTCMinutes())}`;
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
// 小数 1 桁。10 倍して四捨五入した整数から書く（2 進の小数の誤差で 0.30000000000000004 などと出さない）
const oneDecimal = (x: number) => {
  const t = Math.round(x * 10);
  return `${Math.floor(t / 10)}.${t % 10}`;
};
// jq の文字列の埋め込み（\(…)）と同じく、文字列はそのまま、ほかは JSON
const interpolated = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

// 表と添え書きの行。now は epoch 秒（UTC）
function report(records: ProjectRecord[], projectCount: number, days: number, now: number): string[] {
  const jstNow = Math.floor(now) + JST_OFFSET;
  const today = jstNow - (jstNow % DAY);
  const period = Array.from({ length: days }, (_, i) => today - (days - 1 - i) * DAY);
  // 引き継ぎ（message が cache の切れた thread を新しい thread で続ける）で起動した thread は、旧 thread の supersededBy が指す
  const threads = records.flatMap((record) => {
    if ("error" in record) return [];
    const successors = new Set([...record.threads.values()].flatMap((t) => (typeof t.supersededBy === "string" ? [t.supersededBy] : [])));
    return [...record.threads].map(([id, t]) => {
      const epoch = epochOf(t.startedAt);
      const day = epoch === null ? null : epoch + JST_OFFSET - ((epoch + JST_OFFSET) % DAY);
      const model = t.model === undefined || t.model === null || t.model === false ? "なし" : interpolated(t.model);
      return { dir: record.dir, name: record.name, model, handoff: successors.has(id), day };
    });
  });
  const inPeriod = threads.filter((t) => t.day !== null && t.day >= period[0] && t.day <= today);
  // 直近 7 日の平均は期間の日数によらず出すので、日ごとの本数は全期間で数える
  const counts = new Map<number, Map<string, number>>();
  for (const t of threads) {
    if (t.day === null) continue;
    const perDir = counts.get(t.day) ?? new Map<string, number>();
    perDir.set(t.dir, (perDir.get(t.dir) ?? 0) + 1);
    counts.set(t.day, perDir);
  }
  const total = (day: number) => [...(counts.get(day)?.values() ?? [])].reduce((a, b) => a + b, 0);
  const columns = groupBy(inPeriod, (t) => t.dir)
    .map((group) => ({ dir: group[0].dir, name: group[0].name, n: group.length }))
    .sort((a, b) => b.n - a.n || compareCodePoints(a.name, b.name));
  const totals = period.map((day) => ({ day, n: total(day) }));
  const max = Math.max(...totals.map((t) => t.n));
  const sumDays = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += total(today - i * DAY);
    return sum;
  };
  const last7 = sumDays(0, 7);
  const prev7 = sumDays(1, 8);
  const undated = threads.filter((t) => t.day === null);
  const unread = records.flatMap((record) => ("error" in record ? [record] : []));
  const models = groupBy(inPeriod, (t) => t.model)
    .map((group) => ({ model: group[0].model, n: group.length }))
    .sort((a, b) => b.n - a.n || compareCodePoints(a.model, b.model))
    .map((m) => `${m.model} ${m.n}`)
    .join(" / ");
  const lines = [
    `thread の起動本数（JST の日ごと。${dateLabel(period[0])}〜${dateLabel(today)} の ${days} 日。全 ${projectCount} project のうち、期間に起動のあった ${columns.length} project を列に出す）`,
    "",
    // project の列は 0 本を空けて、数のある所を拾いやすくする
    row(["日付", ...columns.map((c) => c.name), "合計"]),
    row(["---", ...columns.map(() => "--:"), "--:"]),
    ...totals.map((t) => row([dayLabel(t.day), ...columns.map((c) => counts.get(t.day)?.get(c.dir) ?? ""), t.n])),
    row(["合計", ...columns.map((c) => c.n), inPeriod.length]),
    "",
    `- 今日 ${dayLabel(today)}: ${total(today)} 本（${timeLabel(jstNow)} 時点の途中の値）`,
    `- 直近 7 日の 1 日平均: 今日を含む ${oneDecimal(last7 / 7)} 本（${dayLabel(today - 6 * DAY)}〜${dayLabel(today)}）、今日を除く ${oneDecimal(prev7 / 7)} 本（${dayLabel(today - 7 * DAY)}〜${dayLabel(today - DAY)}）`,
    `- 期間で最大の日: ${max === 0 ? "なし（期間の起動は 0 本）" : `${totals.filter((t) => t.n === max).map((t) => dayLabel(t.day)).join("・")} の ${max} 本`}`,
    `- model の内数: ${models === "" ? "なし" : models}`,
    `- message の引き継ぎで起動した thread（旧 thread の supersededBy の印）: ${inPeriod.filter((t) => t.handoff).length} 本`,
    `- startedAt が無い・読めないので表に入れていない thread: ${undated.length} 本${
      undated.length === 0
        ? ""
        : `（${groupBy(undated, (t) => t.dir)
            .map((group) => `${group[0].name} ${group.length}`)
            .join("、")}）`
    }`,
  ];
  if (unread.length > 0) {
    lines.push(
      `- thread.json を読めないので数えていない project: ${unread.map((r) => `${r.name}（${r.error}）`).join("、")}。数えた分だけを表にしています。このことを user に伝えてください`,
    );
  }
  return lines;
}

// jq の group_by と同じく、キーのコードポイント順に並べた組
function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item)) ?? [];
    group.push(item);
    groups.set(key(item), group);
  }
  return [...groups].sort(([a], [b]) => compareCodePoints(a, b)).map(([, group]) => group);
}

function main(args: string[]): void {
  if (
    args.length < 1 ||
    args.length > 2 ||
    !isFileOrThrow(`${args[0]}/project.json`) ||
    (args.length === 2 && !(/^[1-9][0-9]{0,2}$/.test(args[1]) && Number(args[1]) <= 366))
  ) {
    usage(["<自分の project のフォルダ> [日数（1〜366。既定 14）]"]);
  }
  const ownDir = realpathSync(args[0]);
  const days = args.length === 2 ? Number(args[1]) : 14;
  const dirs = findProjects(ownDir, ghqRoots());
  // thread のフォルダが無い project は 0 本
  const records = dirs.filter((dir) => isDirectory(`${dir}/threads`)).map(readProjectOnceMore);
  process.stdout.write(`${report(records, dirs.length, days, Date.now() / 1000).join("\n")}\n`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`thread-count: ${(e as Error).message}`);
  process.exit(1);
}
