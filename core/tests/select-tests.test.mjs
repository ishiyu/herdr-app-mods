import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { REFERRERS, changedSymbolsOfDiff, parseShellFile, select } from "./select-tests.ts";

const RUN_SH = "core/tests/run.sh";

const runSh = `#!/usr/bin/env bash
BIN="$HERE/../src/bin"
OUTPUT='{
  "a": 1
}'

setup() {
  T="$(mktemp -d)"
}

open_project() {
  "$BIN/open" "$REPO" demo
}

cleanup() {
  "$BIN/cleanup" "$PROJECT"
}

test_open_makes_project() {
  open_project
}

test_message_sends() {
  open_project
  "$BIN/message" "$PROJECT" t001 hi
}

test_cleanup_removes() {
  cleanup
}

test_output_is_json() {
  echo "$OUTPUT" | jq .
}

test_readme_has_no_old_name() {
  ! grep -q old "$BIN/../../../README.md"
}

test_quote_it() {
  quote_it x
}

test_watch_once() {
  "$BIN/watch" "$PROJECT"
}

test_memory_lists() {
  "$BIN/memory" "$PROJECT"
}

test_pinned_sends() {
  send_pinned
}

# 補助の関数と関数の外の行は末尾に置く（ほかのテストが使う行番号をずらさない）
shopt -s extglob
PINNED=opus

quote_it() { printf '%q' "$1"; }

send_pinned() {
  quote_it "$PINNED"
}

for name in $(declare -F | grep test_); do setup && "$name"; done
`;

// parseShellFile の分け方を見る例
const shellSample = `# 共通
shopt -s extglob
PINNED=opus

quote_it() { printf '%q' "$1"; }

render() {
  cat "$MOD_DIR/prompts/commands"/*.md
}
`;

const files = {
  [RUN_SH]: runSh,
  "core/src/bin/open": `SETTINGS="Bash($MOD_DIR/bin/message *) Bash($MOD_DIR/bin/cleanup *)"
cat "$MOD_DIR/prompts/commands"/*.md
mkdir -p "$PROJECT_DIR/memory"
`,
  "core/src/bin/message": `"$MOD_DIR/bin/report" x
`,
  "core/src/bin/report": `# bin/cleanup から呼ばれることもある
echo report
`,
  "core/src/bin/cleanup": `echo cleanup
`,
  "core/src/bin/watch": `"$MOD_DIR/bin/cleanup" "$PROJECT_DIR"
`,
  "core/src/bin/memory": `echo memory
`,
};

// run.sh の実行の部分の行
const LOOP = runSh.split("\n").findIndex((line) => line.startsWith("for name")) + 1;

function run(paths, libraryDiffs = {}) {
  return select({ paths, files, libraryDiffs });
}

// 1 行を書き換えた -U0 の diff
function oneLineDiff(path, line, from, to) {
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${line} +${line} @@\n-${from}\n+${to}\n`;
}

// 先頭が prefix の行の行番号（1 始まり）
function lineOf(text, prefix) {
  return text.split("\n").findIndex((line) => line.startsWith(prefix)) + 1;
}

function replaceLine(text, line, to) {
  const lines = text.split("\n");
  lines[line - 1] = to;
  return lines.join("\n");
}

test("関数・変数・そのほかの文に分け、空行とコメントの行はどれにも入れない", () => {
  const symbols = parseShellFile(shellSample);
  assert.deepEqual(
    symbols.map((s) => [s.kind, s.name, s.start, s.end]),
    [
      ["top", "2", 2, 2],
      ["var", "PINNED", 3, 3],
      ["fn", "quote_it", 5, 5],
      ["fn", "render", 7, 9],
    ],
  );
  const run = parseShellFile(runSh);
  assert.deepEqual(
    run.filter((s) => s.kind === "var").map((s) => [s.name, s.start, s.end]),
    [
      ["BIN", 2, 2],
      ["OUTPUT", 3, 5],
      ["PINNED", 58, 58],
    ],
  );
});

test("diff の行を、消えた行は元の版の、足した行は新しい版の関数に当てる", () => {
  const newText = runSh.replace("test_message_sends() {\n", "test_message_sends() {\n  echo added\n");
  const diff = "@@ -23,0 +24 @@\n+  echo added\n@@ -29 +30 @@\n-  cleanup\n+  cleanup --all\n";
  const changed = changedSymbolsOfDiff(diff, runSh, newText.replace("  cleanup\n}", "  cleanup --all\n}"));
  assert.deepEqual(
    changed.map((s) => s.name),
    ["test_message_sends", "test_cleanup_removes"],
  );
});

test("bin のスクリプトを変えたら、直に使うテストと、使う関数を通して使うテストを選ぶ", () => {
  assert.deepEqual(run(["core/src/bin/open"]).tests, ["test_message_sends", "test_open_makes_project"]);
  // watch は cleanup を直に呼ぶ
  assert.deepEqual(run(["core/src/bin/cleanup"]).tests, ["test_cleanup_removes", "test_watch_once"]);
});

test("ほかの bin のスクリプトから呼ばれるスクリプトは、呼ぶ側のテストも選ぶ", () => {
  const got = run(["core/src/bin/report"]);
  assert.equal(got.mode, "some");
  assert.deepEqual(got.tests, ["test_message_sends"]);
});

test("許可の規則の文字列・project の下の同じ名前のフォルダは参照に数えない", () => {
  // open は message と cleanup を Bash(... *) の形で書くだけ
  assert.deepEqual(run(["core/src/bin/memory"]).tests, ["test_memory_lists"]);
  assert.deepEqual(run(["core/src/bin/message"]).tests, ["test_message_sends"]);
});

test("run.sh の関数と同じ名前の語が bin にあっても、run.sh の関数の参照に数えない", () => {
  const newText = replaceLine(runSh, 16, '  "$BIN/cleanup" "$PROJECT" --all');
  const got = run([RUN_SH], { [RUN_SH]: { diff: oneLineDiff(RUN_SH, 16, '  "$BIN/cleanup" "$PROJECT"', '  "$BIN/cleanup" "$PROJECT" --all'), oldText: runSh } });
  assert.equal(newText.split("\n")[15], '  "$BIN/cleanup" "$PROJECT" --all');
  assert.deepEqual(got.tests, ["test_cleanup_removes"]);
});

test("run.sh のテストだけを変えたら、そのテストだけを選ぶ", () => {
  const diff = oneLineDiff(RUN_SH, 20, "  open_project", "  open_project ");
  assert.deepEqual(run([RUN_SH], { [RUN_SH]: { diff, oldText: runSh } }).tests, ["test_open_makes_project"]);
});

test("run.sh に空行とテストを足したら、足したテストだけを選ぶ", () => {
  const added = "\ntest_new_one() {\n  open_project\n}\n";
  const diff = `@@ -${LOOP - 1},0 +${LOOP},4 @@\n+test_new_one() {\n+  open_project\n+}\n+\n`;
  const newText = runSh.replace("\nfor name", `${added}\nfor name`);
  const got = select({ paths: [RUN_SH], files: { ...files, [RUN_SH]: newText }, libraryDiffs: { [RUN_SH]: { diff, oldText: runSh } } });
  assert.deepEqual(got.tests, ["test_new_one"]);
});

test("run.sh の関数の外のコードや、どのテストも通る関数（setup）を変えたら全件", () => {
  const diff = oneLineDiff(RUN_SH, LOOP, 'for name in $(declare -F | grep test_); do setup && "$name"; done', "x");
  assert.equal(run([RUN_SH], { [RUN_SH]: { diff, oldText: runSh } }).mode, "all");
  const setupDiff = oneLineDiff(RUN_SH, 8, '  T="$(mktemp -d)"', '  T="$(mktemp -d -t x)"');
  assert.equal(run([RUN_SH], { [RUN_SH]: { diff: setupDiff, oldText: runSh } }).mode, "all");
});

test("run.sh の変数を変えたら、それを使うテストだけを選ぶ", () => {
  const diff = oneLineDiff(RUN_SH, 4, '  "a": 1', '  "a": 2');
  assert.deepEqual(run([RUN_SH], { [RUN_SH]: { diff, oldText: runSh } }).tests, ["test_output_is_json"]);
});

test("run.sh の補助の関数と変数を変えたら、直に使うテストと、補助の関数を通して使うテストを選ぶ", () => {
  const fnLine = lineOf(runSh, "quote_it() {");
  const fnDiff = oneLineDiff(RUN_SH, fnLine, "quote_it() { printf '%q' \"$1\"; }", "quote_it() { printf '%s' \"$1\"; }");
  assert.deepEqual(run([RUN_SH], { [RUN_SH]: { diff: fnDiff, oldText: runSh } }).tests, ["test_pinned_sends", "test_quote_it"]);
  const varDiff = oneLineDiff(RUN_SH, lineOf(runSh, "PINNED="), "PINNED=opus", "PINNED=sonnet");
  assert.deepEqual(run([RUN_SH], { [RUN_SH]: { diff: varDiff, oldText: runSh } }).tests, ["test_pinned_sends"]);
});

test("run.sh の関数の外の設定（shopt など）を変えたら全件", () => {
  const diff = oneLineDiff(RUN_SH, lineOf(runSh, "shopt "), "shopt -s extglob", "shopt -s nullglob");
  assert.equal(run([RUN_SH], { [RUN_SH]: { diff, oldText: runSh } }).mode, "all");
});

test("フォルダを組み立てて読むものは、その下のファイルの変更で選ぶ", () => {
  assert.deepEqual(run(["core/src/prompts/commands/relay.md"]).tests, ["test_message_sends", "test_open_makes_project"]);
});

test("偽物・選び方・workflow・herdr-mod/・host/・agent/・monitor/・package.json を変えたら全件", () => {
  for (const path of [
    "core/tests/stubs/hc",
    "core/tests/select-tests.ts",
    ".github/workflows/local-projects-tests.yml",
    // Herdr の画面の側は bin/open などが組み立てたパスで呼ぶので、名前の参照では拾えない
    "herdr-mod/src/bin/open-list",
    "herdr-mod/src/mod.json",
    // 中核は host/hosts.json の登録から host の実装を読み込むので、名前の参照では拾えない
    "host/hosts.json",
    "host/src/herdr/host.ts",
    // 中核は agent/agents.json の登録から agent の実装を読み込むので、名前の参照では拾えない
    "agent/agents.json",
    "agent/src/claude/draft.ts",
    // 中核は monitor/monitors.json の登録から監視の部品を読み込むので、名前の参照では拾えない
    "monitor/monitors.json",
    "monitor/src/claude-cloud/monitor.ts",
    // node・bun・pnpm の版
    "package.json",
  ]) {
    // 参照が見つからないときも全件になるので、mode だけでなく ALWAYS_ALL に当たった理由まで見る
    assert.deepEqual(run([path]), { mode: "all", tests: [], reasons: [`${path} が変わった（どのテストも使う）`] }, path);
  }
});

test("参照の見つからないファイルは、.js なら node のテストだけ、ほかは全件", () => {
  assert.equal(run(["core/src/state.js"]).mode, "node");
  assert.equal(run(["core/tests/state.test.mjs"]).mode, "node");
  assert.equal(run(["core/tests/json-file.test.ts"]).mode, "node");
  assert.equal(run(["core/src/package.json"]).mode, "all");
});

test(".ts は node のテストだけにせず、run.sh の補助の関数から呼ばれていればその関数を使うテストを選ぶ。参照が無ければ全件", () => {
  const TS = "core/src/bin/render-prompt.ts";
  const withTs = {
    ...files,
    // open_project（test_open_makes_project・test_message_sends が使う）が、.ts を呼ぶ補助の関数 render_prompt を使う
    [RUN_SH]: runSh
      .replace('  "$BIN/open" "$REPO" demo\n', '  "$BIN/open" "$REPO" demo\n  render_prompt\n')
      .replace("\nfor name", '\nrender_prompt() {\n  bun "$BIN/render-prompt.ts" "$@"\n}\n\nfor name'),
    [TS]: 'import { readFileSync } from "node:fs";\nexport function renderPrompt(src: string): string { return readFileSync(src, "utf8"); }\n',
  };
  const got = select({ paths: [TS], files: withTs, libraryDiffs: {} });
  assert.equal(got.mode, "some");
  assert.deepEqual(got.tests, ["test_message_sends", "test_open_makes_project"]);
  assert.equal(select({ paths: [TS], files: { ...files, [TS]: withTs[TS] }, libraryDiffs: {} }).mode, "all");
});

test("bun の入口が import する .ts と、その .ts が import する lib/ の .ts を変えたら、入口を呼ぶテストを選ぶ。参照の無い lib/ の .ts は全件", () => {
  const withDescribe = {
    ...files,
    [RUN_SH]: runSh.replace("for name", 'test_describe_writes() {\n  "$BIN/describe" "$PROJECT" x\n}\n\nfor name'),
    "core/src/bin/describe": '#!/usr/bin/env bun\nimport "./describe.ts";\n',
    "core/src/bin/describe.ts": 'import { writeJsonFile } from "../lib/json-file.ts";\nwriteJsonFile("p", {});\n',
  };
  for (const path of ["core/src/bin/describe.ts", "core/src/lib/json-file.ts"]) {
    const got = select({ paths: [path], files: withDescribe, libraryDiffs: {} });
    assert.equal(got.mode, "some", path);
    assert.deepEqual(got.tests, ["test_describe_writes"], path);
  }
  assert.equal(select({ paths: ["core/src/lib/unused.ts"], files: withDescribe, libraryDiffs: {} }).mode, "all");
});

test("中核（core/）の外は、テストが参照するものだけを見る", () => {
  assert.deepEqual(run(["README.md"]).tests, ["test_readme_has_no_old_name"]);
  // TUI のテストは workflow の tui の job が選び方によらず毎回全件を流すので、macOS のテストは選ばない
  assert.equal(run(["tui/src/main.ts"]).mode, "none");
  assert.equal(run(["tui/tests/screen.test.ts", "tui/package.json"]).mode, "none");
  assert.equal(run(["CLAUDE.md"]).mode, "none");
});

// install.sh が写す中核のファイルを import が増える形で変えて写す一覧を直し忘れると、Herdr の mod が開かなくなる。
// 写し漏れを捕まえる run.sh のテストに、その変更から届くことを、この repo の実際の参照元（REFERRERS）で確かめる
test("install.sh が写す中核のファイル（core/src/state.js）を変えたら、install.sh のテストを選ぶ", () => {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const real = {};
  for (const path of execFileSync("git", ["-C", repo, "ls-files", "-z", "--", ...REFERRERS], { encoding: "utf8" }).split("\0").filter(Boolean)) {
    real[path] = readFileSync(join(repo, path), "utf8");
  }
  const got = select({ paths: ["core/src/state.js"], files: real, libraryDiffs: {} });
  assert.equal(got.mode, "some");
  assert.ok(got.tests.includes("test_herdr_install_copies_every_relative_import"), got.tests.join(" "));
});

// node は import.meta.url を symlink を解いたパスにする。入口の判定がそれと argv[1] をそのまま比べると、main を呼ばずに
// 何も出さず 0 で終わる。本番（CI の job select）と同じく node で起こす。bun は argv[1] も symlink を解いたパスにするので、
// bun test の下の process.execPath で起こすと入口の判定が崩れても通ってしまう
test("tests のフォルダへの symlink を通したパスで呼んでも、選んだ結果を出す", () => {
  const t = mkdtempSync(join(tmpdir(), "select-tests-"));
  const repo = join(t, "repo");
  execFileSync("git", ["init", "-q", "--template=", repo]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]);
  const link = join(t, "tests-link");
  symlinkSync(fileURLToPath(new URL(".", import.meta.url)), link);
  const r = spawnSync("node", [join(link, "select-tests.ts"), "HEAD"], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).mode, "none");
});
