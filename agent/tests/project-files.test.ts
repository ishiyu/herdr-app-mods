// project のフォルダに書く Claude Code のファイル（agent/src/claude/project-files.ts）。open を通した効き方は core/tests/run.sh の
// test_open_creates_project・test_open_rerenders_coordinator_plugin_only_when_changed など
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { coordinatorPluginDir, coordinatorSkillsTemplate, writeCoordinatorCommands, writeProjectInstructions } from "../src/claude/project-files.ts";

const CLAUDE = fileURLToPath(new URL("../src/claude/", import.meta.url)).replace(/\/$/, "");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "project-files-"));
}

test("writeCoordinatorCommands は /pj: の名前空間の plugin に command を展開し、中身が同じなら置き換えず、渡さなくなった command を残さない", () => {
  const project = tempDir();
  const plugin = coordinatorPluginDir(project);
  assert.equal(plugin, `${project}/coordinator-plugin`);
  writeCoordinatorCommands(project, [
    { name: "clear", text: "引き継ぐ\n" },
    { name: "exit", text: "終える\n" },
  ]);
  assert.equal(JSON.parse(readFileSync(`${plugin}/.claude-plugin/plugin.json`, "utf8")).name, "pj");
  assert.deepEqual(readdirSync(`${plugin}/commands`).sort(), ["clear.md", "exit.md"]);
  assert.equal(readFileSync(`${plugin}/commands/clear.md`, "utf8"), "引き継ぐ\n");
  // 中身が同じなら置き換えない（更新時刻が変わらない）
  const old = new Date("2020-01-01T00:00:00Z");
  utimesSync(`${plugin}/commands/clear.md`, old, old);
  writeCoordinatorCommands(project, [
    { name: "clear", text: "引き継ぐ\n" },
    { name: "exit", text: "終える\n" },
  ]);
  assert.equal(statSync(`${plugin}/commands/clear.md`).mtimeMs, old.getTime());
  // 渡さなくなった command は消え、変わった本文は書き直す
  writeCoordinatorCommands(project, [{ name: "clear", text: "書き換えた\n" }]);
  assert.deepEqual(readdirSync(`${plugin}/commands`), ["clear.md"]);
  assert.equal(readFileSync(`${plugin}/commands/clear.md`, "utf8"), "書き換えた\n");
  assert.deepEqual(readdirSync(project).filter((name) => name.startsWith(".coordinator-plugin.")), []);
});

test("writeProjectInstructions は雛形の {{name}} を project の名前にして CLAUDE.md に書く", () => {
  const project = tempDir();
  writeProjectInstructions(project, "demo");
  const written = readFileSync(`${project}/CLAUDE.md`, "utf8");
  const template = readFileSync(`${CLAUDE}/templates/CLAUDE.md`, "utf8").replace(/\n+$/, "");
  assert.equal(written, `${template.split("{{name}}").join("demo")}\n`);
  assert.equal(written.includes("{{name}}"), false);
});

test("coordinatorSkillsTemplate は Claude の実装の templates/coordinator-skills.txt を指す", () => {
  assert.equal(coordinatorSkillsTemplate(), `${CLAUDE}/templates/coordinator-skills.txt`);
  assert.equal(existsSync(coordinatorSkillsTemplate()), true);
});
