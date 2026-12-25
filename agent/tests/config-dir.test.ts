// project の Claude の設定フォルダ（agent/src/claude/config-dir.ts）。open・start・report を通した効き方は core/tests/run.sh の
// test_open_*config_dir*・test_start_*config_dir*・test_report_reads_transcript_in_project_config_dir
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkConfigDirOption,
  claudeConfigDirOf,
  configDirEnvOf,
  configDirInUse,
  configEnvOf,
  putClaudeConfigDir,
  setClaudeConfigDir,
  useClaudeConfigOf,
} from "../src/claude/config-dir.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "config-dir-"));
}

const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, HOME: process.env.HOME };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("useClaudeConfigOf は project の設定フォルダを CLAUDE_CONFIG_DIR にし、持たない project では環境に触れない", () => {
  const project = tempDir();
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo" }));
  process.env.CLAUDE_CONFIG_DIR = "/before";
  assert.equal(claudeConfigDirOf(project), "");
  useClaudeConfigOf(project);
  assert.equal(process.env.CLAUDE_CONFIG_DIR, "/before");
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo", claudeConfigDir: "/sub" }));
  useClaudeConfigOf(project);
  assert.equal(process.env.CLAUDE_CONFIG_DIR, "/sub");
  writeFileSync(join(project, "project.json"), "{");
  assert.throws(() => claudeConfigDirOf(project));
});

test("setClaudeConfigDir は空なら CLAUDE_CONFIG_DIR を外し、空でなければ入れる。configDirInUse は無ければ ~/.claude", () => {
  process.env.HOME = "/home/u";
  process.env.CLAUDE_CONFIG_DIR = "/inherited";
  setClaudeConfigDir("");
  assert.equal(process.env.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(configDirInUse(), "/home/u/.claude");
  setClaudeConfigDir("/sub");
  assert.equal(process.env.CLAUDE_CONFIG_DIR, "/sub");
  assert.equal(configDirInUse(), "/sub");
});

test("configEnvOf は project が設定フォルダを持つときだけ env で CLAUDE_CONFIG_DIR を付け、project.json を読めなければ投げる", () => {
  const project = tempDir();
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo" }));
  assert.deepEqual(configEnvOf(project), []);
  writeFileSync(join(project, "project.json"), JSON.stringify({ name: "demo", claudeConfigDir: "/sub" }));
  assert.deepEqual(configEnvOf(project), ["env", "CLAUDE_CONFIG_DIR=/sub"]);
  writeFileSync(join(project, "project.json"), "{");
  assert.throws(() => configEnvOf(project));
});

test("configDirEnvOf は空なら CLAUDE_CONFIG_DIR を外し、空でなければ付ける", () => {
  assert.deepEqual(configDirEnvOf(""), { setEnv: [], unsetEnv: ["CLAUDE_CONFIG_DIR"] });
  assert.deepEqual(configDirEnvOf("/sub"), { setEnv: [["CLAUDE_CONFIG_DIR", "/sub"]], unsetEnv: [] });
});

test("checkConfigDirOption は default を空に、ある設定フォルダの絶対パスをそのまま返し、相対パス・無いフォルダ・~/.claude を拒む", () => {
  const t = tempDir();
  process.env.HOME = join(t, "home");
  mkdirSync(join(t, "home", ".claude"), { recursive: true });
  mkdirSync(join(t, "work"));
  // symlink を通したパスは、解かずに返す（Keychain の項目の名前は渡されたパスの文字列から作られる）
  symlinkSync(join(t, "work"), join(t, "link"));
  symlinkSync(join(t, "home", ".claude"), join(t, "home-link"));
  assert.deepEqual(checkConfigDirOption("default"), { dir: "" });
  assert.deepEqual(checkConfigDirOption(join(t, "link")), { dir: join(t, "link") });
  for (const bad of ["work", join(t, "none")]) {
    const checked = checkConfigDirOption(bad);
    assert.ok("reason" in checked && checked.reason.startsWith("--config-dir には、ある Claude の設定フォルダを絶対パスで渡してください"), bad);
  }
  for (const home of [join(t, "home", ".claude"), join(t, "home-link")]) {
    const checked = checkConfigDirOption(home);
    assert.ok("reason" in checked && checked.reason.startsWith(`--config-dir に既定の設定フォルダ（${join(t, "home", ".claude")}）は渡せません`), home);
  }
});

test("putClaudeConfigDir は project.json の claudeConfigDir を、既にあれば位置を変えずに書き換え、無ければ末尾に足し、空なら消す", () => {
  const config: Record<string, unknown> = { name: "demo", claudeConfigDir: "/old", coordinator: {} };
  putClaudeConfigDir(config, "/new");
  assert.deepEqual(Object.entries(config), [["name", "demo"], ["claudeConfigDir", "/new"], ["coordinator", {}]]);
  putClaudeConfigDir(config, "");
  assert.deepEqual(Object.keys(config), ["name", "coordinator"]);
  putClaudeConfigDir(config, "/sub");
  assert.deepEqual(Object.entries(config), [["name", "demo"], ["coordinator", {}], ["claudeConfigDir", "/sub"]]);
});
