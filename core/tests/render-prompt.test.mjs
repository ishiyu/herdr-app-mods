// prompt の雛形の置き換え（bin/render-prompt.ts の renderPrompt）。期待のバイト列は、coordinator・thread がこれまで受け取ってきた prompt と同じに
// 固定してある（多バイトの字を 1 字として扱う）。open・start を通した書き出しは tests/run.sh の test_open_and_start_write_multibyte_prompts_unchanged など
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentTerms } from "../src/lib/agent/agent.ts";
import { expandPartMarks, monitorPromptLines, renderPrompt, rulesSectionsOf } from "../src/bin/render-prompt.ts";
import { usableMonitors } from "../src/lib/monitor.ts";

const PROMPTS = fileURLToPath(new URL("../src/prompts/", import.meta.url));

// git は repo のパスを実体のパスで返すので、/var → /private/var のような symlink を解いておく
function tempDir() {
  return realpathSync(mkdtempSync(join(tmpdir(), "render-prompt-")));
}

function gitInit(dir) {
  execFileSync("git", ["init", "-q", "--template=", dir]);
}

function lines(...ls) {
  return Buffer.from(`${ls.join("\n")}\n`);
}

// 雛形 src を置き換えたバイト列。claudeConfigDir は auto-memory の索引を探すフォルダ
function rendered(t, claudeConfigDir, src, ctx) {
  const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, HOME: process.env.HOME };
  process.env.CLAUDE_CONFIG_DIR = claudeConfigDir;
  process.env.HOME = join(t, "home");
  try {
    return Buffer.from(renderPrompt(src, ctx));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("日本語を含む prompt は、印だけを置き換えたバイト列になる。索引のフォルダの名前は日本語 1 字を - 1 つにし、全角の空白だけの行は空行に数える", () => {
  const t = tempDir();
  const repo = join(t, "日本語repo");
  const project = join(repo, ".local/local-projects/demo");
  const rulesDir = join(t, "config/local-projects");
  const config = join(t, "claude-config");
  gitInit(repo);
  mkdirSync(project, { recursive: true });
  mkdirSync(rulesDir, { recursive: true });
  writeFileSync(join(rulesDir, "thread-rules.md"), lines("## 確認すること", "- 一つ目", "　", "- 二つ目"));
  writeFileSync(join(repo, ".local/local-projects/repo-thread-rules.md"), lines("## 自律的にやってよいこと", "- 日本語の行"));
  // 「/日本語」の 4 字が - 4 つになる（C の locale の bash なら、日本語の 9 バイトが - 9 つになっていた）
  const indexDir = join(config, "projects", `${t.replace(/[^0-9A-Za-z]/g, "-")}----repo`, "memory");
  mkdirSync(indexDir, { recursive: true });
  const index = join(indexDir, "MEMORY.md");
  writeFileSync(index, "");
  const src = join(t, "template.md");
  writeFileSync(
    src,
    lines(
      "# 日本語の見出し",
      "{bin} と {project} を使う。決まりは {rules_dir}（全角の括弧）",
      "repo は `{rules_repos}` の分",
      "{thread_rules}",
      "索引は `{repo_memory_index}` を読む",
    ),
  );
  assert.deepEqual(
    rendered(t, config, src, { bin: join(t, "ビン"), project, rulesDir, repos: [repo, join(t, "作業")] }),
    lines(
      "# 日本語の見出し",
      `${t}/ビン と ${project} を使う。決まりは ${rulesDir}（全角の括弧）`,
      `repo は \`${repo}\`・\`${t}/作業\` の分`,
      "",
      "## 決まり",
      "",
      "### 全 project 共通",
      "",
      "#### 確認すること",
      "",
      "- 一つ目",
      "",
      "- 二つ目",
      "",
      `### repo 固有: ${repo}`,
      "",
      "#### 自律的にやってよいこと",
      "",
      "- 日本語の行",
      `索引は \`${index}\` を読む`,
    ),
  );
});

test("project を worktree に置いても、元の checkout の auto-memory の索引を指す", () => {
  const t = tempDir();
  const main = join(t, "work");
  const config = join(t, "claude-config");
  gitInit(main);
  execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]);
  const wt = join(t, "wt");
  execFileSync("git", ["-C", main, "worktree", "add", "-q", wt, "-b", "demo"]);
  const project = join(wt, ".local/local-projects/demo");
  mkdirSync(project, { recursive: true });
  const indexDir = join(config, "projects", main.replace(/[^0-9A-Za-z]/g, "-"), "memory");
  mkdirSync(indexDir, { recursive: true });
  writeFileSync(join(indexDir, "MEMORY.md"), "");
  const src = join(t, "template.md");
  writeFileSync(src, "{repo_memory_index}\n");
  assert.deepEqual(rendered(t, config, src, { bin: "/b", project, rulesDir: "/r", repos: [] }), lines(join(indexDir, "MEMORY.md")));
});

test("元の末尾の改行はすべて落として 1 つ付ける。置き換え先の & $ \\ ` はそのまま入れる", () => {
  const t = tempDir();
  writeFileSync(join(t, "a.md"), "{bin}|{project}|{rules_dir}\n\n\n");
  writeFileSync(join(t, "b.md"), "改行の無い最後の行");
  writeFileSync(join(t, "c.md"), "");
  const ctx = { bin: "/a/&/$&/$1/\\/`", project: "/p/$`/$'/$$", rulesDir: "/r/&", repos: [] };
  const config = join(t, "config");
  assert.deepEqual(rendered(t, config, join(t, "a.md"), ctx), Buffer.from("/a/&/$&/$1/\\/`|/p/$`/$'/$$|/r/&\n"));
  assert.deepEqual(rendered(t, config, join(t, "b.md"), ctx), Buffer.from("改行の無い最後の行\n"));
  assert.deepEqual(rendered(t, config, join(t, "c.md"), ctx), Buffer.from("\n"));
});

test("{rules_repos} は repo ごとに ` で囲んで ・ でつなぐ。repo が無ければ空", () => {
  const t = tempDir();
  writeFileSync(join(t, "a.md"), "`{rules_repos}`\n");
  const ctx = { bin: "/b", project: join(t, "p"), rulesDir: "/r" };
  assert.deepEqual(rendered(t, join(t, "config"), join(t, "a.md"), { ...ctx, repos: ["/r1", "/r 2"] }), lines("`/r1`・`/r 2`"));
  assert.deepEqual(rendered(t, join(t, "config"), join(t, "a.md"), { ...ctx, repos: [] }), lines("``"));
});

test("写す決まりと索引が無ければ、{thread_rules} と {repo_memory_index} の行ごと書かない。git の repo の外でも失敗にしない", () => {
  const t = tempDir();
  const src = join(t, "a.md");
  writeFileSync(src, lines("a", "x {thread_rules} y", "b", "{repo_memory_index} を読む", "c"));
  // 決まりのファイルが無い repo、索引が無い repo
  const repo = join(t, "repo");
  gitInit(repo);
  mkdirSync(join(repo, "p"));
  assert.deepEqual(
    rendered(t, join(t, "config"), src, { bin: "/b", project: join(repo, "p"), rulesDir: join(t, "no-rules"), repos: [repo] }),
    lines("a", "b", "c"),
  );
  // git の repo の外
  mkdirSync(join(t, "outside"));
  assert.deepEqual(
    rendered(t, join(t, "config"), src, { bin: "/b", project: join(t, "outside"), rulesDir: join(t, "no-rules"), repos: [] }),
    lines("a", "b", "c"),
  );
});

test("決まりのフォルダや repo のパスの途中がファイルでも、決まりのファイルは無いものとして扱い、失敗にしない", () => {
  const t = tempDir();
  const src = join(t, "a.md");
  writeFileSync(src, lines("a", "{thread_rules}", "b"));
  writeFileSync(join(t, "file"), "");
  assert.deepEqual(
    rendered(t, join(t, "config"), src, { bin: "/b", project: join(t, "p"), rulesDir: join(t, "file"), repos: [join(t, "file")] }),
    lines("a", "b"),
  );
});

test("決まりのファイルは、コメントと題名を除き、本文のある欄だけを見出しを 2 段下げて写す", () => {
  const content = [
    "前置き",
    "# 題名",
    "<!--",
    "説明",
    "## 隠れた欄",
    "-->",
    "",
    "## 確認すること",
    "",
    "- 一つ目 <!-- 行の中 --> の続き",
    // 全角の空白、タブ・空白・NBSP・CR だけの行は空行に数える
    "　",
    "\t \u00a0\r",
    "",
    "- 二つ目",
    "### 小見出し",
    // U+FEFF は bash の [[:space:]] に入らないので、本文の行に数える
    "\ufeff",
    "- 三つ目",
    "",
    "## 空の欄",
    "<!-- 本文が無い -->",
    "　",
    "## 見出しでない行の欄",
    "##見出しでない",
    "## 最後の欄",
    "",
    "- 改行の無い最後の行",
  ].join("\n");
  assert.equal(
    rulesSectionsOf(content),
    [
      "前置き",
      "",
      "#### 確認すること",
      "",
      "- 一つ目  の続き",
      "",
      "",
      "",
      "- 二つ目",
      "##### 小見出し",
      "\ufeff",
      "- 三つ目",
      "",
      "#### 見出しでない行の欄",
      "",
      "##見出しでない",
      "",
      "#### 最後の欄",
      "",
      "- 改行の無い最後の行",
    ].join("\n"),
  );
  // 改行で終わるファイルも同じ。本文のある欄が無ければ空
  assert.equal(rulesSectionsOf("## 欄\n- a\n"), "#### 欄\n\n- a");
  assert.equal(rulesSectionsOf("# 題名\n## 欄\n<!-- 説明 -->\n"), "");
});

test("元のファイルが読めなければ投げる", () => {
  const t = tempDir();
  assert.throws(() => rendered(t, join(t, "config"), join(t, "no-such.md"), { bin: "/b", project: "/p", rulesDir: "/r", repos: [] }), /no-such\.md/);
});

// 中核の雛形の全部（prompts/ の下の .md）に、登録した agent（Claude の実装）の語を差し込める。表に無いキーがあると投げ、値を返し漏らした
// 印が残ると {agent: が描いた prompt に出る
test("中核の prompt と command の雛形の全部に agent の語を差し込むと、投げずに {agent: が残らない", () => {
  const files = readdirSync(PROMPTS, { recursive: true }).filter((name) => name.endsWith(".md"));
  for (const name of ["thread.md", "coordinator.md", "commands/clear.md"]) assert.ok(files.includes(name), `雛形に ${name} が無い: ${files}`);
  for (const name of files) {
    const template = readFileSync(join(PROMPTS, name), "utf8");
    const expanded = expandPartMarks(template);
    assert.equal(expanded.includes("{agent:"), false, `${name} に {agent: が残っている`);
    assert.equal(expanded.includes("{monitor_lines}"), false, `${name} に {monitor_lines} が残っている`);
  }
});

// 偽の語の表。値が文字列のキーと関数のキーを 1 つずつ、空の段落を 1 つ
const fakeTerms = { ...agentTerms, name: "omp", backgroundStopLine: "", command: (name) => `x:${name}` };

test("知らないキー・文字列のキーへの引数・関数のキーに引数なしは、印をそのまま添えて投げる", () => {
  assert.throws(() => expandPartMarks("a {agent:nope} b", fakeTerms), { message: "prompt の雛形に知らない印 {agent:nope} があります" });
  assert.throws(() => expandPartMarks("{agent:name:x}", fakeTerms), { message: "prompt の雛形に知らない印 {agent:name:x} があります" });
  assert.throws(() => expandPartMarks("`{agent:command}`", fakeTerms), { message: "prompt の雛形に知らない印 {agent:command} があります" });
  // Object の継承したキー（toString など）も表のキーとして扱わない
  assert.throws(() => expandPartMarks("{agent:toString}", fakeTerms), { message: "prompt の雛形に知らない印 {agent:toString} があります" });
});

test("印は表の値に、引数つきの印は関数に引数を渡した値になる。値の中の $ や {bin} はそのまま入る", () => {
  assert.equal(expandPartMarks("thread の {agent:name}（別）と `{agent:command:umbrella …}`", fakeTerms), "thread の omp（別）と `x:umbrella …`");
  assert.equal(expandPartMarks("{agent:name}", { ...fakeTerms, name: "$& {bin}" }), "$& {bin}");
});

test("印だけの行の値が空ならその行を書かず、文の途中の印は空になる", () => {
  assert.equal(expandPartMarks("a\n{agent:backgroundStopLine}\nb", fakeTerms), "a\nb");
  assert.equal(expandPartMarks("a\n  {agent:backgroundStopLine}  \nb", fakeTerms), "a\nb");
  assert.equal(expandPartMarks("a\nx{agent:backgroundStopLine}y\nb", fakeTerms), "a\nxy\nb");
  // 値が空でなければ、印だけの行もその値の行になる
  assert.equal(expandPartMarks("a\n{agent:name}\nb", fakeTerms), "a\nomp\nb");
});

test("{monitor_lines} の行は部品が返す行を改行でつないだものにし、1 つも無ければ行を書かない", () => {
  assert.equal(expandPartMarks("a\n{monitor_lines}\nb", fakeTerms, () => ["- 一つ目", "- 二つ目"]), "a\n- 一つ目\n- 二つ目\nb");
  assert.equal(expandPartMarks("a\n{monitor_lines}\nb", fakeTerms, () => []), "a\nb");
  // 行の前後の空白は印だけの行に数える。ほかの文と同じ行にあれば、その文を黙って消さずに投げる
  assert.equal(expandPartMarks("a\n  {monitor_lines}\nb", fakeTerms, () => ["- 一つ目"]), "a\n- 一つ目\nb");
  assert.throws(() => expandPartMarks("- 次の知らせ: {monitor_lines}", fakeTerms, () => ["- 一つ目"]), /ほかの文と同じ行にあります/);
});

test("監視の部品の登録を読めなければ、理由を stderr に 1 行出して {monitor_lines} の行を書かずに進む", (t) => {
  const errors = [];
  t.mock.method(console, "error", (line) => errors.push(line));
  const throwing = () => {
    throw new Error("登録ファイル x を読めません");
  };
  assert.equal(expandPartMarks("a\n{monitor_lines}\nb", fakeTerms, throwing), "a\nb");
  assert.deepEqual(errors, ["監視の部品の登録を読めないので、coordinator の prompt に部品の知らせの受け方を書きません: 登録ファイル x を読めません"]);
});

test("監視の部品の 1 つを読み込めなくても、読めた部品の行を {monitor_lines} の行に入れ、読めない部品の名前と理由を stderr に出す", (t) => {
  const errors = [];
  t.mock.method(console, "error", (line) => errors.push(line));
  const loader = () =>
    usableMonitors(() => [
      { name: "broken", error: "壊れた部品" },
      { name: "ok", impl: { coordinatorPromptLine: "- ok の知らせ" } },
    ]);
  assert.equal(expandPartMarks("a\n{monitor_lines}\nb", fakeTerms, () => monitorPromptLines(loader)), "a\n- ok の知らせ\nb");
  assert.deepEqual(errors, ["監視の部品 broken を読み込めないので使いません: 壊れた部品"]);
});

// 登録した監視の部品（claude-cloud）が返す行が、coordinator の prompt の {monitor_lines} の行に入る
test("coordinator の prompt の {monitor_lines} の行に、登録した部品の行が入る", () => {
  const expanded = expandPartMarks(readFileSync(join(PROMPTS, "coordinator.md"), "utf8"));
  assert.ok(expanded.includes("\n- この project が呼んだクラウドのセッション（"), "クラウドのセッションの節が無い");
});
