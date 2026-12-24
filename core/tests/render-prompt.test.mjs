// prompt の雛形の置き換え（bin/render-prompt.ts の renderPrompt）。期待のバイト列は、coordinator・thread がこれまで受け取ってきた prompt と同じに
// 固定してある（多バイトの字を 1 字として扱う）。open・start を通した書き出しは tests/run.sh の test_open_and_start_write_multibyte_prompts_unchanged など
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryDirNameOf, renderPrompt, rulesSectionsOf } from "../src/bin/render-prompt.ts";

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
      "索引は `{auto_memory}` を読む",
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

test("repo 固有の thread 用の決まりは、置き場の新しい名前（.local/local-projects）にあればそれを、無ければ古い名前（.local/hc-projects）を写す", () => {
  const t = tempDir();
  const fresh = join(t, "fresh");
  const old = join(t, "old");
  for (const repo of [fresh, old]) mkdirSync(join(repo, ".local/hc-projects"), { recursive: true });
  mkdirSync(join(fresh, ".local/local-projects"), { recursive: true });
  writeFileSync(join(fresh, ".local/local-projects/repo-thread-rules.md"), lines("## 確認すること", "- 新しい置き場の行"));
  writeFileSync(join(fresh, ".local/hc-projects/repo-thread-rules.md"), lines("## 確認すること", "- 古い置き場の行"));
  writeFileSync(join(old, ".local/hc-projects/repo-thread-rules.md"), lines("## 確認すること", "- 古い置き場だけの行"));
  const src = join(t, "template.md");
  writeFileSync(src, "{thread_rules}\n");
  assert.equal(
    rendered(t, join(t, "claude-config"), src, { bin: "/b", project: join(t, "project"), rulesDir: join(t, "rules"), repos: [fresh, old] }).toString("utf8"),
    [
      "",
      "## 決まり",
      "",
      `### repo 固有: ${fresh}`,
      "",
      "#### 確認すること",
      "",
      "- 新しい置き場の行",
      "",
      `### repo 固有: ${old}`,
      "",
      "#### 確認すること",
      "",
      "- 古い置き場だけの行",
      "",
    ].join("\n"),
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
  writeFileSync(src, "{auto_memory}\n");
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

test("写す決まりと索引が無ければ、{thread_rules} と {auto_memory} の行ごと書かない。git の repo の外でも失敗にしない", () => {
  const t = tempDir();
  const src = join(t, "a.md");
  writeFileSync(src, lines("a", "x {thread_rules} y", "b", "{auto_memory} を読む", "c"));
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

test("索引のフォルダの名前は、英数字以外を 1 字ずつ - にする。サロゲートのペアの字も 1 字", () => {
  assert.equal(memoryDirNameOf("/Users/a.b_c=1/日本語🎉"), "-Users-a-b-c-1-----");
});

test("元のファイルが読めなければ投げる", () => {
  const t = tempDir();
  assert.throws(() => rendered(t, join(t, "config"), join(t, "no-such.md"), { bin: "/b", project: "/p", rulesDir: "/r", repos: [] }), /no-such\.md/);
});
