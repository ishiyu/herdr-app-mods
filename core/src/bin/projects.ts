// いまある project の一覧を出す。coordinator が、user の依頼や thread の報告が別の project の領分かを判断し、回送を提案するために呼ぶ。
// project の探し方は lib/find-projects.ts（ghq の root の下の <repo>/.local/<local-projects か hc-projects>/<名前>）。
// coordinator が動いているかは、relay が送れるかと同じ判定（project.json の terminal の前面で、その project の prompt を
// 渡された claude が動いているか）。
// 何を扱う project かは project.json の description（describe が書く 1 行）。空なら、umbrella の題名と最近の thread の
// 題名で代える（扱う範囲ではなく最近の作業）。
// 入口は拡張子の無い projects（coordinator の許可の規則 Bash(<bin>/projects *) がパスを名前で指すため）で、import されたら動く。
//
// usage: projects <自分の project のフォルダ>
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareCodePoints, findProjects, ghqRoots, isFile, visibleNames } from "../lib/find-projects.ts";

const BIN = dirname(fileURLToPath(import.meta.url));

// 説明が空のときに代わりに出す、最近の thread の題名の数
const RECENT_THREADS = 3;

type JsonObject = Record<string, unknown>;

function usage(): never {
  // 前の bash の版の $0 と同じく、呼ばれた入口のパスを出す
  console.error(`usage: ${process.argv[1]} <自分の project のフォルダ>`);
  process.exit(1);
}

// 前の bash の版は欄ごとの jq の失敗を無視していた。読めない・JSON のオブジェクトでないファイルは、どの欄も無いとみなす
function readObject(path: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
  } catch {
    return null;
  }
}

// jq の // と同じく、null・false・無いものを無いとみなす
function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

// jq -r の出力をコマンド置換で受けた形。文字列はそのまま、ほかは 2 字下げの JSON（DEL は jq と同じく \u007f）。末尾の改行を落とす
function jqRaw(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2).replaceAll("\x7f", "\\u007f");
  return text.replace(/\n+$/, "");
}

// 最近の thread の題名。片付けた thread（threads/.deleted/）も数える。thread の id は起動の順に増えるので、番号の大きい順に並べる。
// 同じ番号は、前の bash の版の sort -rn と同じく行全体の逆順（threads/ の側が先）
function recentTitles(dir: string): string[] {
  const entries: { n: bigint; line: string; path: string }[] = [];
  for (const parent of [`${dir}/threads`, `${dir}/threads/.deleted`]) {
    for (const id of visibleNames(parent)) {
      const path = `${parent}/${id}/thread.json`;
      if (!/^t[0-9]+$/.test(id) || !isFile(path)) continue;
      entries.push({ n: BigInt(id.slice(1)), line: `${id.slice(1)} ${path}`, path });
    }
  }
  entries.sort((a, b) => (a.n === b.n ? compareCodePoints(b.line, a.line) : a.n < b.n ? 1 : -1));
  const titles: string[] = [];
  for (const { path } of entries) {
    const thread = readObject(path);
    // ask で作った質問だけの行は、project が扱う作業ではないので数えない
    if (thread === null || thread.kind === "question" || !present(thread.title)) continue;
    const title = jqRaw(thread.title);
    if (title === "") continue;
    titles.push(title);
    if (titles.length >= RECENT_THREADS) break;
  }
  return titles;
}

// terminal の前面で、この project の prompt を渡された claude が動いているか。host の層（_host.sh）を TS に移すまでは、bash の
// is_claude_with を呼ぶ。終了コード 1（動いていない）と 2（hc から読めなかった）は、前の bash の版と同じく「動いていない」に数える
function coordinatorAlive(terminal: string, dir: string): boolean {
  const result = spawnSync(
    "bash",
    ["-c", 'source "$0" && is_claude_with "$@"', join(BIN, "_lib.sh"), terminal, `${dir}/coordinator-prompt.md`],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (result.error) throw result.error;
  return result.status === 0;
}

function coordinatorOf(config: JsonObject | null, dir: string): string {
  const coordinator = config?.coordinator;
  // jq の .coordinator.terminal は、coordinator がオブジェクトでも null でもなければ失敗する。失敗は記録なしとみなす
  const record =
    typeof coordinator === "object" && coordinator !== null && !Array.isArray(coordinator)
      ? (coordinator as JsonObject).terminal
      : undefined;
  const terminal = present(record) ? jqRaw(record) : "";
  if (terminal === "") return "動いていない（terminal の記録なし）";
  return coordinatorAlive(terminal, dir) ? `動いている（${terminal}）` : `動いていない（terminal: ${terminal}）`;
}

// project を 1 つ書く
function projectLines(dir: string, repo: string, ownDir: string): string[] {
  const config = readObject(`${dir}/project.json`);
  const name = present(config?.name) ? jqRaw(config?.name) : basename(dir);
  const lines = [
    `- ${name}${dir === ownDir ? "（自分）" : ""}`,
    `  フォルダ: ${dir}`,
    `  repo: ${repo}`,
    `  coordinator: ${coordinatorOf(config, dir)}`,
  ];
  const description = typeof config?.description === "string" ? jqRaw(config.description) : "";
  if (description !== "") {
    lines.push(`  説明: ${description}`);
    return lines;
  }
  lines.push("  説明: （未設定。umbrella と最近の thread の題名で代える）");
  if (typeof config?.umbrella === "string") {
    const title = typeof config.umbrellaTitle === "string" ? ` ${config.umbrellaTitle}` : "";
    const umbrella = jqRaw(config.umbrella + title);
    if (umbrella !== "") lines.push(`  umbrella: ${umbrella}`);
  }
  const titles = recentTitles(dir);
  if (titles.length > 0) lines.push(`  最近の thread: ${titles.join(" / ")}`);
  return lines;
}

// repo のフォルダは、project のフォルダから最後の /.local/<置き場>/<名前> を除いたもの（前の bash の版の ${dir%/.local/*/*}。
// 置き場の名前は見ない）。当たらなければフォルダのまま
function repoDirOf(dir: string): string {
  for (let i = dir.lastIndexOf("/.local/"); i >= 0; i = dir.lastIndexOf("/.local/", i - 1)) {
    if (dir.slice(i + "/.local/".length).includes("/")) return dir.slice(0, i);
    if (i === 0) break;
  }
  return dir;
}

// repo の表示。ghq の root の下（<root>/<host>/<owner>/<repo> 以上の深さ）なら <owner>/<repo>…、外ならフォルダの名前
function repoLabel(repoDir: string, roots: string[]): string {
  for (const root of roots) {
    if (!repoDir.startsWith(`${root}/`)) continue;
    const rel = repoDir.slice(root.length + 1);
    if (rel.split("/").length >= 3) return rel.slice(rel.indexOf("/") + 1);
  }
  return repoDir.slice(repoDir.lastIndexOf("/") + 1);
}

function main(args: string[]): void {
  if (args.length !== 1 || !isFile(`${args[0]}/project.json`)) usage();
  const ownDir = realpathSync(args[0]);
  const roots = ghqRoots();
  // 自分の project を先頭に置く。ghq の外にあっても載せる
  for (const dir of findProjects(ownDir, roots)) {
    process.stdout.write(`${projectLines(dir, repoLabel(repoDirOf(dir), roots), ownDir).join("\n")}\n`);
  }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`projects: ${(e as Error).message}`);
  process.exit(1);
}
