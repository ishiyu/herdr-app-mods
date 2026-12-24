// prompt の雛形の置き換え（bin/render-prompt.ts）。期待のバイト列は、coordinator・thread がこれまで受け取ってきた prompt と同じに
// 固定してある（多バイトの字を 1 字として扱う）。open・start を通した書き出しは tests/run.sh の test_open_and_start_write_multibyte_prompts_unchanged など
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { memoryDirNameOf, rulesSectionsOf } from "../src/bin/render-prompt.ts";

const SCRIPT = fileURLToPath(new URL("../src/bin/render-prompt.ts", import.meta.url));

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

// CLI を 1 回起動する。claudeConfigDir は auto-memory の索引を探すフォルダ
function render(t, claudeConfigDir, args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: claudeConfigDir, HOME: join(t, "home") },
  });
}

function rendered(t, claudeConfigDir, args) {
  const r = render(t, claudeConfigDir, args);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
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
  const dst = join(t, "out.md");
  rendered(t, config, [join(t, "ビン"), project, rulesDir, "2", repo, join(t, "作業"), src, dst]);
  assert.deepEqual(
    readFileSync(dst),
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
  rendered(t, join(t, "claude-config"), ["/b", join(t, "project"), join(t, "rules"), "2", fresh, old, src, join(t, "out.md")]);
  assert.equal(
    readFileSync(join(t, "out.md"), "utf8"),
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
  rendered(t, config, ["/b", project, "/r", "0", src, join(t, "out.md")]);
  assert.deepEqual(readFileSync(join(t, "out.md")), lines(join(indexDir, "MEMORY.md")));
});

test("元の末尾の改行はすべて落として 1 つ付ける。置き換え先の & $ \\ ` はそのまま入れる。組を並べると 1 回の起動で全部書く", () => {
  const t = tempDir();
  writeFileSync(join(t, "a.md"), "{bin}|{project}|{rules_dir}\n\n\n");
  writeFileSync(join(t, "b.md"), "改行の無い最後の行");
  writeFileSync(join(t, "c.md"), "");
  const bin = "/a/&/$&/$1/\\/`";
  const project = "/p/$`/$'/$$";
  rendered(t, join(t, "config"), [bin, project, "/r/&", "0", ...["a", "b", "c"].flatMap((n) => [join(t, `${n}.md`), join(t, `${n}.out`)])]);
  assert.deepEqual(readFileSync(join(t, "a.out")), Buffer.from("/a/&/$&/$1/\\/`|/p/$`/$'/$$|/r/&\n"));
  assert.deepEqual(readFileSync(join(t, "b.out")), Buffer.from("改行の無い最後の行\n"));
  assert.deepEqual(readFileSync(join(t, "c.out")), Buffer.from("\n"));
});

test("{rules_repos} は repo ごとに ` で囲んで ・ でつなぐ。repo が無ければ空", () => {
  const t = tempDir();
  writeFileSync(join(t, "a.md"), "`{rules_repos}`\n");
  rendered(t, join(t, "config"), ["/b", join(t, "p"), "/r", "2", "/r1", "/r 2", join(t, "a.md"), join(t, "two.out")]);
  rendered(t, join(t, "config"), ["/b", join(t, "p"), "/r", "0", join(t, "a.md"), join(t, "none.out")]);
  assert.deepEqual(readFileSync(join(t, "two.out")), lines("`/r1`・`/r 2`"));
  assert.deepEqual(readFileSync(join(t, "none.out")), lines("``"));
});

test("写す決まりと索引が無ければ、{thread_rules} と {auto_memory} の行ごと書かない。git の repo の外でも失敗にしない", () => {
  const t = tempDir();
  const src = join(t, "a.md");
  writeFileSync(src, lines("a", "x {thread_rules} y", "b", "{auto_memory} を読む", "c"));
  // 決まりのファイルが無い repo、索引が無い repo
  const repo = join(t, "repo");
  gitInit(repo);
  mkdirSync(join(repo, "p"));
  rendered(t, join(t, "config"), ["/b", join(repo, "p"), join(t, "no-rules"), "1", repo, src, join(t, "repo.out")]);
  assert.deepEqual(readFileSync(join(t, "repo.out")), lines("a", "b", "c"));
  // git の repo の外
  mkdirSync(join(t, "outside"));
  rendered(t, join(t, "config"), ["/b", join(t, "outside"), join(t, "no-rules"), "0", src, join(t, "outside.out")]);
  assert.deepEqual(readFileSync(join(t, "outside.out")), lines("a", "b", "c"));
});

test("決まりのフォルダや repo のパスの途中がファイルでも、決まりのファイルは無いものとして扱い、失敗にしない", () => {
  const t = tempDir();
  const src = join(t, "a.md");
  writeFileSync(src, lines("a", "{thread_rules}", "b"));
  writeFileSync(join(t, "file"), "");
  rendered(t, join(t, "config"), ["/b", join(t, "p"), join(t, "file"), "1", join(t, "file"), src, join(t, "out.md")]);
  assert.deepEqual(readFileSync(join(t, "out.md")), lines("a", "b"));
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

// node は import.meta.url を symlink を解いたパスにし、argv[1] は解かない。入口の判定がそれをそのまま比べると、main を呼ばずに
// 何も書かず 0 で終わる。macOS の /tmp・/var も symlink なので、bin の置き場のどこかに symlink があれば起きる。
// 本番は bun で動き、bun は argv[1] も解くので起きないが、node で動かしても崩れない判定を保つ
test("bin のフォルダへの symlink を通したパスで呼んでも、prompt を書く", () => {
  const t = tempDir();
  const link = join(t, "bin-link");
  symlinkSync(fileURLToPath(new URL("../src/bin", import.meta.url)), link);
  writeFileSync(join(t, "a.md"), "{bin}\n");
  const r = spawnSync(process.execPath, [join(link, "render-prompt.ts"), "/b", "/p", "/r", "0", join(t, "a.md"), join(t, "a.out")], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: join(t, "config"), HOME: join(t, "home") },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readFileSync(join(t, "a.out")), lines("/b"));
});

test("元のファイルが読めない・引数が足りないときは、理由を stderr に出して 0 でない終了コードで終わる", () => {
  const t = tempDir();
  const missing = render(t, join(t, "config"), ["/b", "/p", "/r", "0", join(t, "no-such.md"), join(t, "out.md")]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /^render-prompt: .*no-such\.md/);
  const noPair = render(t, join(t, "config"), ["/b", "/p", "/r", "0"]);
  assert.notEqual(noPair.status, 0);
  assert.match(noPair.stderr, /^render-prompt: 元と先の組/);
  const oddPair = render(t, join(t, "config"), ["/b", "/p", "/r", "0", join(t, "a.md")]);
  assert.notEqual(oddPair.status, 0);
  const noCount = render(t, join(t, "config"), ["/b", "/p", "/r"]);
  assert.notEqual(noCount.status, 0);
  assert.match(noCount.stderr, /^render-prompt: repo の数がありません/);
  // repo の数より repo が少ないと、元と先を repo と取り違えるので止める
  const fewRepos = render(t, join(t, "config"), ["/b", "/p", "/r", "3", "/r1", join(t, "a.md")]);
  assert.notEqual(fewRepos.status, 0);
  assert.match(fewRepos.stderr, /^render-prompt: repo が 3 個に足りません/);
});
