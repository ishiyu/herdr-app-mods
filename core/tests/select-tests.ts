#!/usr/bin/env node
// 作業ブランチの変更から、流す bin/ のテスト（tests/run.sh の test_*）を選ぶ。選び漏れはテスト漏れになるので、
// 決められないものはすべて全件に倒す。
//
// usage: node core/tests/select-tests.ts <base の ref> [<head の ref>（既定は HEAD）]
//   stdout: {"mode":"all"|"some"|"node"|"none","tests":[...],"reasons":[...],"base":...,"paths":[...]}
//     all  全件（bin と node）    some  tests の名前の bin のテストと node のテスト
//     node node のテストだけ      none  中核（core/）のテストを流さない
//
// 選び方: 変わったもの（ファイル、または bin/_lib.sh・bin/_host.sh・tests/run.sh の中の関数と変数）から、それを
// 名前で参照する bin/ のスクリプトと関数をたどり、たどり着いた test_* を選ぶ。参照は文字列で探すので、関係の無い
// ものまで拾うことはあっても（その分は余計に流れるだけ）、名前を書かずに使うもの（`$BIN/$name` のような組み立て）は
// 拾えない。次のときは全件にする:
// - テストの偽物（tests/stubs/）・この選び方・workflow・Herdr の画面の側（herdr-mod/）・古いパスの symlink（project-threads）・
//   node・bun・pnpm の版を書いた repo の直下の package.json が変わった
// - 3 つのファイルの関数の外の、変数の代入でない行（source や run.sh の実行の部分）が変わった、またはそこにたどり着いた
// - 変わったファイルを参照するものが見つからない（.js・.mjs は node のテストで確かめるものとして除く）
// 偽物は、受けた引数を記録して決めた値を返すだけで bin/ のスクリプトを動かさないので、参照元に数えない。
// 偽物が bin/ のスクリプトを動かすようにしたら、偽物も参照元に入れること。シェルのコメントの行は参照に数えない
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 解析した関数（fn）・変数の代入（var）・関数の外の文（top）の 1 件。start と end は 1 始まりの行番号で、body はその行の範囲の本文
type ShellSymbol = { kind: "fn" | "var" | "top"; name: string; start: number; end: number; body: string };
type ChangedSymbol = { kind: ShellSymbol["kind"]; name: string; line: string };
// 参照元になるもの。id はファイルなら repo からのパス、ライブラリの中なら `<fn|var|top>:<ファイル>:<名前>`
type Unit = { id: string; text: string };
type LibraryDiff = { diff: string; oldText: string };
type Selection = { mode: "all" | "some" | "node" | "none"; tests: string[]; reasons: string[] };

// 中核のスクリプトの側とテストの側。参照の探し方は、スクリプトを SRC からの相対のパス、テストを tests/ の下のパスとして見る
const SRC = "core/src/";
const TESTS = "core/tests/";
const RUN_SH = `${TESTS}run.sh`;
// 関数と変数を 1 つずつ参照の単位にするファイル。どれも、bin/ のスクリプトかテストの全部が source する
const LIBRARIES = [RUN_SH, `${SRC}bin/_lib.sh`, `${SRC}bin/_host.sh`];
// 参照元として読むもの（git ls-tree に渡すパス）。herdr-mod/install.sh は中核の一覧の判定のファイルを写すので、
// それらを変えたら、写し漏れを捕まえる run.sh の test_herdr_install_* まで届くよう参照元に入れる
export const REFERRERS = [`${SRC}bin`, RUN_SH, "herdr-mod/install.sh"];

const ALWAYS_ALL = [
  /^core\/tests\/stubs\//,
  /^core\/tests\/select-tests\.ts$/,
  /^\.github\/workflows\/local-projects-tests\.yml$/,
  // bin/open・bin/overview と run.sh は `$REPO_DIR/herdr-mod/src/bin/…` の形で組み立てて呼ぶので、名前の参照では拾えない
  /^herdr-mod\//,
  // repo の外から古いパスで bin/ を呼ぶための symlink（project-threads → core/src）
  /^project-threads$/,
  // node・bun・pnpm の版（devEngines）。どのテストもこの版で動く
  /^package\.json$/,
];
// 単体テスト（*.test.mjs・*.test.ts）。bin/ のテストを流すときはいつも全部流す（tests/run.sh の最後の bun test）。
// 選んだ結果の mode の名前 node は、この単体テストのこと
const NODE_TEST = /^core\/tests\/[^/]+\.test\.(mjs|ts)$/;

// 中核のファイルの、参照を探すときのパス（SRC の下は SRC からの相対、TESTS の下は tests/ から）。中核の外なら null
function coreRelative(path: string): string | null {
  if (path.startsWith(SRC)) return path.slice(SRC.length);
  if (path.startsWith(TESTS)) return `tests/${path.slice(TESTS.length)}`;
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// bash のファイルを、トップレベルの関数（`name() {` から行頭の `}` まで。1 行で閉じるものはその行だけ）と、
// 関数の外の文に分ける。文は行頭から始まる行から、字下げした行・引用符や閉じ括弧で始まる行（複数行の文字列の続き）が
// 続くあいだ。続きを見落とすと文字列の行が関数の外のコードになって全件に倒れるだけなので、続きは広く取らない。
// 行頭の `NAME=` で始まる文は変数の代入として名前を持つ。空行と行頭の `#` の行はどれにも入れない。行番号は 1 始まり
export function parseShellFile(text: string): ShellSymbol[] {
  const lines = text.split("\n");
  const symbols: Omit<ShellSymbol, "body">[] = [];
  let statement: Omit<ShellSymbol, "body"> | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fn = /^([A-Za-z_][A-Za-z0-9_]*)\(\)\s*\{(.*)$/.exec(line);
    if (fn) {
      let end = i;
      if (!/\}\s*$/.test(fn[2])) {
        end = lines.findIndex((l, j) => j > i && /^\}/.test(l));
        if (end < 0) throw new Error(`関数 ${fn[1]} の終わりが見つかりません（${i + 1} 行目）`);
      }
      symbols.push({ kind: "fn", name: fn[1], start: i + 1, end: end + 1 });
      statement = null;
      i = end;
      continue;
    }
    if (/^\s*$/.test(line) || /^#/.test(line)) continue;
    if (statement && /^[\s'"})\]]/.test(line)) {
      statement.end = i + 1;
      continue;
    }
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    statement = assign
      ? { kind: "var", name: assign[1], start: i + 1, end: i + 1 }
      : { kind: "top", name: String(i + 1), start: i + 1, end: i + 1 };
    symbols.push(statement);
  }
  return symbols.map((s) => ({ ...s, body: lines.slice(s.start - 1, s.end).join("\n") }));
}

function symbolAt(symbols: ShellSymbol[], line: number): ShellSymbol | undefined {
  return symbols.find((s) => s.start <= line && line <= s.end);
}

// `git diff -U0` から、変わった関数・変数・文を返す。消えた行は元の版の、足した行は新しい版のものに当てる
export function changedSymbolsOfDiff(diff: string, oldText: string, newText: string): ChangedSymbol[] {
  const oldSymbols = parseShellFile(oldText);
  const newSymbols = parseShellFile(newText);
  const changed = new Map<string, ChangedSymbol>();
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (line.startsWith("---") || line.startsWith("+++")) continue;
    let s: ShellSymbol | undefined;
    if (line.startsWith("-")) s = symbolAt(oldSymbols, oldLine++);
    else if (line.startsWith("+")) s = symbolAt(newSymbols, newLine++);
    else continue;
    if (s) changed.set(`${s.kind}:${s.name}`, { kind: s.kind, name: s.name, line: line.trim() });
  }
  return [...changed.values()];
}

// 変わったファイルを参照しているかを見る正規表現。ファイルは `/名前` で、フォルダは `/フォルダ` のあとに名前が
// 続かない形（`$dir/templates/$rules`・`"$dir/prompts/commands"/*.md` のような組み立て）で参照されたものとして扱う
function pathPatterns(path: string): RegExp[] {
  const rel = coreRelative(path);
  if (rel === null) return [new RegExp(`\\.\\./${escapeRe(path)}(?![\\w.-])`)];
  const parts = rel.split("/");
  // 次の 3 つは、名前が同じでもそのファイルを使っていないので数えない。数えると、どの変更も open を使う 300 件余りに広がる
  // - `Bash(<パス> *)`: claude の設定に書く許可の規則（open は bin/ のほぼすべてを、thread の設定は report をこの形で書く）
  // - 後ろに `/` が続く: 同じ名前のフォルダ（`~/.claude/projects/` など）
  // - `$PROJECT/`・`$PROJECT_DIR/` の下: project のフォルダの中の memory/・umbrella/ など
  const patterns = [new RegExp(`(?<!PROJECT|PROJECT_DIR)/${escapeRe(parts.at(-1)!)}(?![\\w./-]| \\*\\))`)];
  for (let n = 1; n < parts.length; n++) {
    const dir = parts.slice(0, n).join("/");
    // bin/ は `$MOD_DIR/bin` を prompt の置き換えに渡すなど、中のスクリプトを使わない参照が多い。bin/ の
    // スクリプトは名前で呼ばれるので、フォルダの参照は数えない
    if (dir === "bin" || dir === "tests") continue;
    patterns.push(new RegExp(`/${escapeRe(dir)}(?![\\w.-]|/[\\w.-])`));
  }
  return patterns;
}

function namePattern(name: string): RegExp {
  return new RegExp(`(?<![\\w-])${escapeRe(name)}(?![\\w-])`);
}

// 単位の id: ファイルは repo からのパス、ライブラリの中は `<fn|var|top>:<ファイル>:<名前>`
function patternsOf(id: string): RegExp[] {
  const symbol = /^(fn|var):[^:]+:(.+)$/.exec(id);
  return symbol ? [namePattern(symbol[2])] : pathPatterns(id);
}

// units: 参照元になるもの [{id, text}]。targets: 変わったものの id
// 参照をたどってたどり着いた units の id と、変わったものごとに直に参照する units を返す
export function referrersOf(units: Unit[], targets: string[]): { reached: Set<string>; direct: Map<string, string[]> } {
  const reached = new Set<string>();
  const direct = new Map<string, string[]>();
  const queue = [...targets];
  while (queue.length > 0) {
    const target = queue.shift()!;
    const patterns = patternsOf(target);
    // run.sh の関数と変数は run.sh の中からしか使えない（bin/ の `cleanup` などの語を、同じ名前の関数と取り違えない）
    const scope = target.includes(`:${RUN_SH}:`) ? `:${RUN_SH}:` : "";
    for (const unit of units) {
      if (unit.id === target || !unit.id.includes(scope) || !patterns.some((re) => re.test(unit.text))) continue;
      if (!direct.has(target)) direct.set(target, []);
      direct.get(target)!.push(unit.id);
      if (reached.has(unit.id)) continue;
      reached.add(unit.id);
      queue.push(unit.id);
    }
  }
  return { reached, direct };
}

// 参照を探す本文。シェルのコメントの行を除き、host_run_child の引数を外す。host_run_child は hc run で別の
// terminal の子として起動するだけで、テストの偽の hc は引数を記録するだけなので、渡したスクリプトはテストで動かない
// （open が起動する watch を数えると、watch から呼ぶ cleanup などの変更まで open を使う 300 件余りに広がる）
function referenceText(path: string, text: string): string {
  if (/\.m?js$/.test(path)) return text;
  return text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/(\bhost_run_child\b(?!\(\))).*/, "$1"))
    .join("\n");
}

// files: {<パス>: <新しい版の中身>}（REFERRERS の下のファイル）。libraryDiffs: {<パス>: {diff, oldText}}
export function select({
  paths,
  files,
  libraryDiffs,
}: {
  paths: string[];
  files: Record<string, string>;
  libraryDiffs: Record<string, LibraryDiff>;
}): Selection {
  const reasons: string[] = [];
  const all = (why: string): Selection => ({ mode: "all", tests: [], reasons: [...reasons, why] });

  for (const path of paths) {
    if (ALWAYS_ALL.some((re) => re.test(path))) return all(`${path} が変わった（どのテストも使う）`);
  }

  const units: Unit[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (!LIBRARIES.includes(path)) {
      units.push({ id: path, text: referenceText(path, text) });
      continue;
    }
    for (const s of parseShellFile(text)) {
      units.push({ id: `${s.kind}:${path}:${s.name}`, text: referenceText(path, s.body) });
    }
  }

  const targets: string[] = [];
  const changedTests = new Set<string>();
  for (const path of paths) {
    if (NODE_TEST.test(path)) {
      reasons.push(`${path} は node のテスト`);
      continue;
    }
    if (!LIBRARIES.includes(path)) {
      targets.push(path);
      continue;
    }
    const { diff, oldText } = libraryDiffs[path];
    for (const s of changedSymbolsOfDiff(diff, oldText, files[path] ?? "")) {
      if (s.kind === "top") return all(`${path} の関数の外が変わった: ${s.line}`);
      targets.push(`${s.kind}:${path}:${s.name}`);
      if (path === RUN_SH && s.kind === "fn" && s.name.startsWith("test_")) changedTests.add(s.name);
    }
  }

  const { reached, direct } = referrersOf(units, targets);
  const allBy = [...reached].find((id) => id.startsWith("top:"));
  if (allBy) {
    const via = [...direct].find(([, by]) => by.includes(allBy))![0];
    return all(`${allBy} が ${via} を参照する（top:<ファイル>:<行> は関数の外のコード）`);
  }

  for (const path of paths) {
    if (coreRelative(path) === null || LIBRARIES.includes(path) || NODE_TEST.test(path) || direct.has(path)) continue;
    if (/\.m?js$/.test(path)) {
      reasons.push(`${path} は bin/ のテストから参照されない（node のテストで確かめる）`);
      continue;
    }
    return all(`${path} を参照する bin/ のスクリプトとテストが見つからない`);
  }

  const testPrefix = `fn:${RUN_SH}:test_`;
  const existing = new Set(units.map((u) => u.id));
  const tests = new Set(changedTests);
  for (const id of reached) if (id.startsWith(testPrefix)) tests.add(id.slice(`fn:${RUN_SH}:`.length));
  for (const name of [...tests]) if (!existing.has(`fn:${RUN_SH}:${name}`)) tests.delete(name);
  for (const [target, by] of direct) {
    const n = by.filter((id) => id.startsWith(testPrefix)).length;
    reasons.push(`${target} を直に参照する: テスト ${n} 件・ほか ${by.length - n} 件`);
  }
  if (changedTests.size > 0) reasons.push(`変わったテスト ${changedTests.size} 件`);
  const touchesCore = paths.some((path) => coreRelative(path) !== null);
  const mode = tests.size > 0 ? "some" : touchesCore ? "node" : "none";
  return { mode, tests: [...tests].sort(), reasons };
}

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function main(baseRef: string, head: string): { base: string; paths: string[] } & Selection {
  process.chdir(git(["rev-parse", "--show-toplevel"]).trim());
  const base = git(["merge-base", baseRef, head]).trim();
  const paths = git(["diff", "--no-renames", "--name-only", base, head]).split("\n").filter(Boolean);
  const files: Record<string, string> = {};
  for (const path of git(["ls-tree", "-r", "-z", "--name-only", head, "--", ...REFERRERS])
    .split("\0")
    .filter(Boolean)) {
    files[path] = git(["show", `${head}:${path}`]);
  }
  const libraryDiffs: Record<string, LibraryDiff> = {};
  for (const path of LIBRARIES.filter((p) => paths.includes(p))) {
    const existed = git(["ls-tree", "--name-only", base, "--", path]).trim() !== "";
    libraryDiffs[path] = {
      diff: git(["diff", "-U0", "--no-renames", base, head, "--", path]),
      oldText: existed ? git(["show", `${base}:${path}`]) : "",
    };
  }
  return { base, paths, ...select({ paths, files, libraryDiffs }) };
}

// <head の ref> は、過去のブランチで何が選ばれるかを手元で見るためのもの。
// node は import.meta.url を symlink を解いたパスにし、process.argv[1] は解かない。呼ぶパスに symlink が入っても
// main を呼ぶよう、実体のパスどうしで比べる（呼ばれないと何も出さずに 0 で終わり、workflow が選んだ結果を読めない）。
// argv[1] が無い（node -e・REPL から import した）ときは CLI ではないので比べない。同じ判定が bin/render-prompt.ts にある
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length < 3 || process.argv.length > 4) {
    console.error("usage: node core/tests/select-tests.ts <base の ref> [<head の ref>]");
    process.exit(2);
  }
  console.log(JSON.stringify(main(process.argv[2], process.argv[3] ?? "HEAD")));
}
