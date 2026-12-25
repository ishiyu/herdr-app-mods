// thread の状況を 1 回で見せる（/pj:status と pj status）。前回見せた後に終わったもの・あなた待ち・取り込み待ちの PR・動いている thread・
// 前回見せた後の見張りの知らせを、決まった形の Markdown で出す。coordinator は出力を言い換えずに貼るので、中身はここで全部決める。
// 読むのは thread のファイル・prs.json・notices.jsonl・terminal の様子（thread-listing.ts。pj ls と同じ読み方）と手元の git だけで、
// GitHub には問い合わせない。見出し・タブの判定は state.js の rowsOf・tabOf をそのまま使い、写しを作らない。
// 前回見せた時刻は <project>/status-shown-at（utcStamp の 1 行）に、出力を書いた後に書く（--peek なら書かない）。
// 入口は拡張子の無い status（coordinator の command が打つ）と、pj status が呼ぶこのファイル。テストは出力を組み立てる関数を import する。
//
// usage: status <project のフォルダ> [--peek]
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contextLabel, hasQuestion, questionTitleOf, rowsOf, tabOf } from "../state.js";
import { spawnFailure } from "../lib/child-process.ts";
import { usage } from "../lib/cli.ts";
import { useHostOf } from "../lib/host.ts";
import { localDateHourMinute, localHourMinute, parseUtcStamp, utcStamp } from "../lib/clock.ts";
import { jqRaw } from "../lib/jq.ts";
import { NOTICES_FILE, type Notice, parseNotices } from "../lib/notices.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import { writeLine } from "../lib/report-mark.ts";
import { readListing, type Row } from "./thread-listing.ts";

const BIN = dirname(fileURLToPath(import.meta.url));
const SHOWN_AT_FILE = "status-shown-at";

// threads/<id>/prs.json の PR 1 件のうち出すもの。CI の状態と main との差は、取り込み待ちに出しうる open の PR だけが持つ
export type PrView = { number: unknown; open: { checks: unknown; lag: string } | null };
// recordedAt は prs.json の更新時刻。pr-watch は中身が変わったときだけ書くので、その状態を見張りが記録した時刻になる
export type ThreadPrs = { recordedAt: Date; prs: PrView[] };

export type StatusInput = {
  now: Date;
  // 前回見せた時刻。見せた記録が無ければ null
  shownAt: Date | null;
  rows: Row[];
  // thread の id → prs.json。prs.json の無い thread は持たない
  prs: Map<string, ThreadPrs>;
  // notices.jsonl の全部（書いた順）
  notices: Notice[];
};

// 今日なら時と分、今日でなければ日付も付ける（手元の時刻）
function timeLabel(date: Date, now: Date): string {
  return localDateHourMinute(date).slice(0, 10) === localDateHourMinute(now).slice(0, 10) ? localHourMinute(date) : localDateHourMinute(date);
}

// 前回見せた時刻と同じ秒も「前回から」に含める。status-shown-at も報告・知らせの at も秒までなので、同じ秒を除くと、
// 前回の読み取りの後に同じ秒のうちに書かれた 1 件がどの回にも出ない。含めると、前回の読み取りの前に同じ秒に書かれた 1 件は 2 回出る
function since(at: Date, shownAt: Date | null): boolean {
  return shownAt === null || at.getTime() >= shownAt.getTime();
}

function reportSince(stamp: unknown, shownAt: Date | null, what: string): boolean {
  if (shownAt === null) return true;
  if (typeof stamp !== "string") throw new Error(`${what} がありません`);
  return since(parseUtcStamp(stamp), shownAt);
}

const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, " ");

// 1 件の見出し行と、その下の 2 字下げの行。無い値（null・空）の行は出さない
function item(row: Row, details: [string, string | null | undefined][]): string[] {
  const { thread } = row;
  const head = `- ${thread.id} ${row.group} ${oneLine(String(thread.title ?? ""))}`.trimEnd();
  return [head, ...details.filter(([, value]) => typeof value === "string" && value !== "").map(([label, value]) => `  ${label}: ${oneLine(value as string)}`)];
}

function section(name: string, entries: string[][]): string[] {
  return [`## ${name}（${entries.length}）`, ...(entries.length === 0 ? ["なし"] : entries.flat())];
}

// 出力の全文（末尾の改行まで）。入力だけで決まる
export function statusText({ now, shownAt, rows, prs, notices }: StatusInput): string {
  const reportOf = (row: Row) => row.thread.report as Record<string, unknown> | null;
  const summaryOf = (row: Row) => reportOf(row)?.summary as string | undefined;
  const isDone = (row: Row) => reportOf(row)?.status === "done";

  const finished = rows
    .filter((row) => isDone(row) && reportSince(reportOf(row)?.at, shownAt, `threads/${row.thread.id}/status.json の at`))
    .map((row) => {
      const numbers = (prs.get(row.thread.id)?.prs ?? []).map((pr) => `#${jqRaw(pr.number)}`);
      return item(row, [
        ["要約", summaryOf(row)],
        ["詳細", reportOf(row)?.detail as string | undefined],
        ["PR", numbers.join("・")],
      ]);
    });

  const yours = rows
    .filter((row) => tabOf(row.group) === "要対応")
    .map((row) => item(row, hasQuestion(row.thread) ? [["質問", String(questionTitleOf(row.thread.question))]] : [["要約", summaryOf(row)]]));

  const merging = rows.filter(isDone).flatMap((row) => {
    const file = prs.get(row.thread.id);
    if (file === undefined) return [];
    return file.prs.flatMap(({ number, open }) => open === null
      ? []
      : [item(row, [["PR", `#${jqRaw(number)} CI ${open.checks === null ? "不明" : jqRaw(open.checks)}（${timeLabel(file.recordedAt, now)} に記録）。${open.lag}`]])]);
  });

  const moving = rows
    .filter((row) => tabOf(row.group) === "作業中" || tabOf(row.group) === "待ち")
    .map((row) => {
      const report = reportOf(row);
      let expected: string | null = null;
      if (report?.status === "waiting" && typeof report.expectedAt === "string") {
        const at = parseUtcStamp(report.expectedAt);
        expected = `${timeLabel(at, now)}${now.getTime() > at.getTime() ? "（過ぎている）" : ""}`;
      }
      return item(row, [
        ["要約", summaryOf(row)],
        ["見込み", expected],
        ["context", contextLabel(report?.contextTokens)],
      ]);
    });

  const told = notices
    .filter((notice) => since(notice.at, shownAt))
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .map((notice) => [`- ${timeLabel(notice.at, now)} ${notice.kind} ${oneLine(notice.text)}`]);

  const lines = [
    `thread の状況（${timeLabel(now, now)} 時点。${shownAt === null ? "前回見せた記録はありません" : `前回見せたのは ${timeLabel(shownAt, now)}`}）`,
    "",
    ...section("前回から終わったもの", finished),
    "",
    ...section("あなた待ち", yours),
    "",
    ...section("取り込み待ちの PR", merging),
    "",
    ...section("動いている thread", moving),
    "",
    ...section("前回からの見張りの知らせ", told),
  ];
  return `${lines.join("\n")}\n`;
}

function git(repo: string, args: string[]): { ok: true; out: string } | { ok: false; reason: string } {
  const result = spawnSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  const failure = spawnFailure(result);
  if (failure === null) return { ok: true, out: result.stdout.trim() };
  return { ok: false, reason: result.stderr?.trim().split("\n")[0] || failure };
}

// PR の branch が、repo の既定のブランチ（origin/HEAD の指す先）より何コミット遅れているか。fetch はせず、手元の origin の記録で数える
export function mainLagOf(repo: unknown, branch: unknown): string {
  if (typeof repo !== "string" || typeof branch !== "string") return "main との差は不明（prs.json に repo か branch がありません）";
  const head = git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (!head.ok) return `main との差は不明（${head.reason}）`;
  // origin/main の main。既定のブランチを main と決め打ちしない
  const name = head.out.replace(/^origin\//, "");
  const count = git(repo, ["rev-list", "--count", `refs/remotes/origin/${branch}..${head.out}`]);
  if (!count.ok) return `${name} との差は不明（${count.reason}）`;
  return count.out === "0" ? `${name} に追いついている` : `${name} より ${count.out} コミット遅れ（手元の origin の記録）`;
}

// thread の prs.json。無ければ undefined。open の PR は main との差も数える（git を PR ごとに 2 回呼ぶ）
function threadPrsOf(project: string, id: string): ThreadPrs | undefined {
  const path = `${project}/threads/${id}/prs.json`;
  if (!isFileOrThrow(path)) return undefined;
  const recordedAt = statSync(path).mtime;
  let records: unknown;
  try {
    records = (JSON.parse(readFileSync(path, "utf8")) as { prs?: unknown } | null)?.prs ?? [];
  } catch (e) {
    throw new Error(`threads/${id}/prs.json を読めません: ${(e as Error).message}`);
  }
  if (!Array.isArray(records)) throw new Error(`threads/${id}/prs.json の prs が配列ではありません`);
  return {
    recordedAt,
    prs: (records as Record<string, unknown>[]).map((pr) => ({
      number: pr.number,
      open: pr.state === "OPEN" ? { checks: pr.checks ?? null, lag: mainLagOf(pr.repo, pr.branch) } : null,
    })),
  };
}

function readShownAt(project: string): Date | null {
  const path = `${project}/${SHOWN_AT_FILE}`;
  if (!isFileOrThrow(path)) return null;
  try {
    return parseUtcStamp(readFileSync(path, "utf8").trim());
  } catch (e) {
    throw new Error(`${SHOWN_AT_FILE} を読めません: ${(e as Error).message}`);
  }
}

async function main(args: string[]): Promise<number> {
  if (!(args.length === 1 || (args.length === 2 && args[1] === "--peek")) || !isFileOrThrow(`${args[0]}/project.json`)) {
    usage(["<project のフォルダ> [--peek]"]);
  }
  const project = resolve(args[0]);
  // thread の terminal の番号は project を開いた host のものなので、環境ではなく project.json の host で選ぶ（pj ls と同じ）
  useHostOf(project);
  const peek = args.length === 2;
  const now = new Date();

  const read = await readListing(project);
  if (!read.ok) {
    console.error(read.error);
    return 1;
  }
  const rows: Row[] = rowsOf(read.threads, read.terminals);
  const shownAt = readShownAt(project);
  // どの thread の PR を出すか（done か）は statusText が決める。ここで絞ると同じ判断が 2 か所になる
  const prs = new Map<string, ThreadPrs>();
  for (const row of rows) {
    const file = threadPrsOf(project, row.thread.id);
    if (file !== undefined) prs.set(row.thread.id, file);
  }
  const noticesPath = `${project}/${NOTICES_FILE}`;
  const notices = isFileOrThrow(noticesPath) ? parseNotices(readFileSync(noticesPath, "utf8")) : [];

  process.stdout.write(statusText({ now, shownAt, rows, prs, notices }));
  if (peek) return 0;
  try {
    // 出力の 1 行目の「いま」と同じ値を書く
    writeLine(`${project}/${SHOWN_AT_FILE}`, utcStamp(now));
  } catch (e) {
    console.error(`status: ${SHOWN_AT_FILE} を書けません（次も前回からの分が同じに出ます）: ${(e as Error).message}`);
    return 1;
  }
  return 0;
}

// bun は argv[1] を symlink を解いた実体のパスにする
if (process.argv[1] !== undefined && [join(BIN, "status"), join(BIN, "status.ts")].includes(realpathSync(process.argv[1]))) {
  try {
    // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
    process.exitCode = await main(process.argv.slice(2));
  } catch (e) {
    console.error(`status: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
