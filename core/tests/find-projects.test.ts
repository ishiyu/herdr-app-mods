// project の探し方（src/lib/find-projects.ts の findProjects）。ghq は起動せず、一時フォルダに作った root を渡す。
// 一覧の出力と ghq の root の読み方は tests/run.sh の test_projects_* と test_thread_count_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProjects } from "../src/lib/find-projects.ts";

// macOS の tmpdir は symlink（/var → /private/var）なので、実パスで比べる
function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "find-projects-")));
}

// <フォルダ>/project.json を作り、フォルダを返す
function project(dir: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "project.json"), '{"name":"x"}\n');
  return dir;
}

test("新しい名前の置き場を古い名前より先に、それぞれパスの順で拾い、自分の project を先頭に置く", () => {
  const root = tempDir();
  const own = project(join(tempDir(), "repo", ".local", "local-projects", "own"));
  const oldB = project(join(root, "github.com", "acme", "b", ".local", "hc-projects", "pj"));
  const newB = project(join(root, "github.com", "acme", "b", ".local", "local-projects", "pj"));
  const newA = project(join(root, "github.com", "acme", "a", ".local", "local-projects", "pj"));
  assert.deepEqual(findProjects(own, [root]), [own, newA, newB, oldB]);
});

test("古い名前が新しい名前への symlink の repo と、.local が元の checkout への symlink の worktree で、同じ project を 1 回だけ実パスで返す", () => {
  const root = tempDir();
  const own = project(join(tempDir(), "own"));
  const app = join(root, "github.com", "acme", "app");
  const search = project(join(app, ".local", "local-projects", "search"));
  symlinkSync("local-projects", join(app, ".local", "hc-projects"));
  mkdirSync(`${app}=feature-1`);
  symlinkSync(join(app, ".local"), join(`${app}=feature-1`, ".local"));
  assert.deepEqual(findProjects(own, [root]), [own, search]);
});

test("ghq の外の自分の project も先頭に返し、root の下にもあれば 2 回目を返さない", () => {
  const root = tempDir();
  const own = project(join(root, "github.com", "me", "tools", ".local", "local-projects", "pj"));
  const other = project(join(root, "github.com", "me", "tools", ".local", "local-projects", "other"));
  assert.deepEqual(findProjects(own, [root]), [own, other]);
  const outside = project(join(tempDir(), "outside"));
  assert.deepEqual(findProjects(outside, [root]), [outside, other, own]);
});

test(". で始まる名前と project.json の無いフォルダを拾わない", () => {
  const root = tempDir();
  const own = project(join(tempDir(), "own"));
  const kept = project(join(root, "h", "o", "r", ".local", "local-projects", "pj"));
  project(join(root, ".h", "o", "r", ".local", "local-projects", "pj"));
  project(join(root, "h", ".o", "r", ".local", "local-projects", "pj"));
  project(join(root, "h", "o", ".r", ".local", "local-projects", "pj"));
  project(join(root, "h", "o", "r", ".local", "local-projects", ".pj"));
  mkdirSync(join(root, "h", "o", "r2", ".local", "local-projects", "empty"), { recursive: true });
  // project.json がフォルダのものも拾わない
  mkdirSync(join(root, "h", "o", "r3", ".local", "local-projects", "dir", "project.json"), { recursive: true });
  assert.deepEqual(findProjects(own, [root]), [own, kept]);
});

test("root が複数なら root の順に返し、無い root は飛ばす", () => {
  const first = tempDir();
  const second = tempDir();
  const own = project(join(tempDir(), "own"));
  const z = project(join(second, "h", "o", "a", ".local", "local-projects", "pj"));
  const a = project(join(first, "h", "o", "z", ".local", "local-projects", "pj"));
  assert.deepEqual(findProjects(own, [first, join(first, "nowhere"), second]), [own, a, z]);
  assert.deepEqual(findProjects(own, [second, first]), [own, z, a]);
});

// root/<host>/<owner>/<repo> の深さより浅い・深い所の置き場は拾わない
test("<root>/<host>/<owner>/<repo> の深さの置き場だけを見る", () => {
  const root = tempDir();
  const own = project(join(tempDir(), "own"));
  project(join(root, "h", "o", ".local", "local-projects", "shallow"));
  project(join(root, "h", "o", "r", "sub", ".local", "local-projects", "deep"));
  assert.deepEqual(findProjects(own, [root]), [own]);
});

test("権限が無くて project.json を調べられない project のフォルダは、失敗にせず飛ばす", () => {
  const root = tempDir();
  const own = project(join(tempDir(), "own"));
  const place = join(root, "h", "o", "r", ".local", "local-projects");
  const kept = project(join(place, "a"));
  const locked = project(join(place, "b"));
  chmodSync(locked, 0o000);
  try {
    assert.deepEqual(findProjects(own, [root]), [own, kept]);
  } finally {
    chmodSync(locked, 0o755);
  }
});
