// pj ls の本体。project の thread を、一覧のタブ（要対応・作業中・待ち・対応完了）の判定まで済ませて出す。
// 画面（TUI・後で作る Tern のプラグイン）と my-agents が、thread のファイルの置き場所や判定の写しを持たずに同じ一覧を読むための形。
// 判定は state.js をそのまま使い、写しを作らない。terminal の様子は bin/_host.sh の host_terminals から取り、hc を直接呼ばない。
//
// usage: node pj-ls.mjs <project のフォルダの絶対パス> [--json]
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { currentReportOf, hasQuestion, questionTitleOf, rowsOf, tabCountsOf, tabOf } from "../state.js";

// 項目を消す・意味を変えるときだけ上げる。足すだけなら上げない
const VERSION = 1;
const BIN = dirname(fileURLToPath(import.meta.url));

async function readTextFile(path) {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

// Herdr の mod（main.js の read）と同じファイルを同じ意味で読む。threads/.deleted/ は名前で外れる。
// bin/start は terminal を起動してから thread.json を書くので、書かれるまでは出さない
async function readThreads(project) {
  const dir = join(project, "threads");
  const ids = (await readdir(dir)).filter((name) => /^t\d+$/.test(name)).sort();
  const threads = [];
  for (const id of ids) {
    const meta = await readTextFile(join(dir, id, "thread.json"));
    if (meta === null) continue;
    const report = await readTextFile(join(dir, id, "status.json"));
    const question = await readTextFile(join(dir, id, "question.md"));
    const current = currentReportOf(await readTextFile(join(dir, id, "report-current")));
    threads.push({ ...JSON.parse(meta), report: report === null ? null : JSON.parse(report), question, current });
  }
  return threads;
}

// thread の terminal のうち動いているものの様子。thread が 1 つも terminal を持たなければ host に問い合わせない
function terminalsOf(threads) {
  const addresses = [...new Set(threads.map((x) => x.terminal).filter((x) => typeof x === "string" && x !== ""))];
  if (addresses.length === 0) return [];
  const out = execFileSync("bash", ["-c", 'source "$0" && host_terminals "$@"', join(BIN, "_host.sh"), ...addresses], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out);
}

function listingOf(project, threads, terminals) {
  const rows = rowsOf(threads, terminals);
  return {
    version: VERSION,
    project,
    tabs: tabCountsOf(rows),
    threads: rows.map(({ thread, terminal, group, summary }) => ({
      id: thread.id,
      title: thread.title ?? null,
      startedAt: thread.startedAt ?? null,
      tab: tabOf(group),
      group,
      terminal: terminal?.address ?? null,
      status: terminal?.status ?? null,
      summary,
      report: thread.report === null
        ? null
        : { status: thread.report.status, at: thread.report.at, summary: thread.report.summary, detail: thread.report.detail ?? null },
      question: hasQuestion(thread) ? questionTitleOf(thread.question) : null,
    })),
  };
}

// 人が読む表。列はタブで区切り、1 行目は列の名前
function tableOf(listing) {
  const lines = [["タブ", "見出し", "id", "題名", "要約"]];
  for (const x of listing.threads) lines.push([x.tab, x.group, x.id, x.title ?? "", x.summary]);
  return lines.map((cells) => cells.map((cell) => cell.replace(/[\t\n]+/g, " ")).join("\t")).join("\n") + "\n";
}

const [project, ...options] = process.argv.slice(2);
const threads = await readThreads(project);
let terminals;
try {
  terminals = terminalsOf(threads);
} catch (e) {
  process.stderr.write(`thread の terminal の様子を host から読めませんでした: ${(e.stderr || e.message).trim()}\n`);
  process.exit(1);
}
const listing = listingOf(project, threads, terminals);
process.stdout.write(options.includes("--json") ? `${JSON.stringify(listing, null, 2)}\n` : tableOf(listing));
