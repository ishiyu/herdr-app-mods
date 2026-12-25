// project のフォルダに書く Claude Code のファイル（agent/src/claude/project-files.ts）。open を通した効き方は core/tests/run.sh の
// test_open_creates_project・test_open_rerenders_coordinator_plugin_only_when_changed など
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { splitCommandTemplate } from "../../core/src/lib/command-template.ts";
import { coordinatorPluginDir, coordinatorSkillsTemplate, writeCoordinatorCommands, writeProjectInstructions } from "../src/claude/project-files.ts";

const CLAUDE = fileURLToPath(new URL("../src/claude/", import.meta.url)).replace(/\/$/, "");
const COMMAND_TEMPLATES = fileURLToPath(new URL("../../core/src/prompts/commands/", import.meta.url)).replace(/\/$/, "");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "project-files-"));
}

test("writeCoordinatorCommands は /pj: の名前空間の plugin に command を展開し、中身が同じなら置き換えず、渡さなくなった command を残さない", () => {
  const project = tempDir();
  const plugin = coordinatorPluginDir(project);
  assert.equal(plugin, `${project}/coordinator-plugin`);
  writeCoordinatorCommands(project, [
    { name: "clear", description: "引き継ぐ", argumentHint: null, text: "引き継ぐ\n" },
    { name: "exit", description: "終える", argumentHint: null, text: "終える\n" },
  ]);
  assert.equal(JSON.parse(readFileSync(`${plugin}/.claude-plugin/plugin.json`, "utf8")).name, "pj");
  assert.deepEqual(readdirSync(`${plugin}/commands`).sort(), ["clear.md", "exit.md"]);
  assert.equal(readFileSync(`${plugin}/commands/clear.md`, "utf8"), "---\ndescription: 引き継ぐ\n---\n\n引き継ぐ\n");
  // 中身が同じなら置き換えない（更新時刻が変わらない）
  const old = new Date("2020-01-01T00:00:00Z");
  utimesSync(`${plugin}/commands/clear.md`, old, old);
  writeCoordinatorCommands(project, [
    { name: "clear", description: "引き継ぐ", argumentHint: null, text: "引き継ぐ\n" },
    { name: "exit", description: "終える", argumentHint: null, text: "終える\n" },
  ]);
  assert.equal(statSync(`${plugin}/commands/clear.md`).mtimeMs, old.getTime());
  // 渡さなくなった command は消え、変わった本文は書き直す
  writeCoordinatorCommands(project, [{ name: "clear", description: "引き継ぐ", argumentHint: null, text: "書き換えた\n" }]);
  assert.deepEqual(readdirSync(`${plugin}/commands`), ["clear.md"]);
  assert.equal(readFileSync(`${plugin}/commands/clear.md`, "utf8"), "---\ndescription: 引き継ぐ\n---\n\n書き換えた\n");
  assert.deepEqual(readdirSync(project).filter((name) => name.startsWith(".coordinator-plugin.")), []);
});

test("writeCoordinatorCommands は説明を description に、引数の例を JSON の文字列の argument-hint にした front matter を本文の前に書く", () => {
  const project = tempDir();
  writeCoordinatorCommands(project, [
    { name: "count", description: "数を出す（local projects の coordinator 用）", argumentHint: "[日数（既定 14）]", text: "数える\n\n$ARGUMENTS\n" },
    { name: "plain", description: "引数を取らない", argumentHint: null, text: "本文\n" },
  ]);
  const commands = `${coordinatorPluginDir(project)}/commands`;
  assert.equal(
    readFileSync(`${commands}/count.md`, "utf8"),
    '---\ndescription: 数を出す（local projects の coordinator 用）\nargument-hint: "[日数（既定 14）]"\n---\n\n数える\n\n$ARGUMENTS\n',
  );
  assert.equal(readFileSync(`${commands}/plain.md`, "utf8"), "---\ndescription: 引数を取らない\n---\n\n本文\n");
});

// 中核の雛形から分けた説明・引数の例・本文で書き出すと、雛形と同じバイト列になる（front matter の形を中核から Claude の実装に
// 移しても、Claude Code が読む command は変わらない）。分けて書き出すのは語を差し込んだ後の文だが、印は front matter の形に
// 関わらないので、差し込む前の雛形で比べる
test("中核の command の雛形 8 本を分けて書き出すと、雛形と同じバイト列になる", () => {
  const names = readdirSync(COMMAND_TEMPLATES).filter((name) => name.endsWith(".md")).sort();
  assert.equal(names.length, 8);
  const project = tempDir();
  const template = new Map(names.map((name) => [name, readFileSync(`${COMMAND_TEMPLATES}/${name}`, "utf8")]));
  writeCoordinatorCommands(
    project,
    names.map((name) => ({ name: name.slice(0, -".md".length), ...splitCommandTemplate(template.get(name)!, name) })),
  );
  for (const name of names) {
    assert.equal(readFileSync(`${coordinatorPluginDir(project)}/commands/${name}`, "utf8"), template.get(name), name);
  }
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
