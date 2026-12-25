// project のフォルダと設定の置き場に書く、Claude Code が読むファイル（project の指示の CLAUDE.md・coordinator の command の plugin・
// coordinator の skill の一覧の雛形）。ファイルの名前と plugin の形（.claude-plugin/plugin.json・commands/・/pj: の名前空間）は
// Claude Code の決まりなので、中核（bin/open.ts）は名前と本文だけを渡す
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDirectory } from "../../../core/src/lib/agent-api.ts";
import type { CoordinatorCommand } from "../../../core/src/lib/agent/agent.ts";

const TEMPLATES = fileURLToPath(new URL("templates", import.meta.url));
const COMMANDS_PLUGIN_MANIFEST = fileURLToPath(new URL("commands-plugin/.claude-plugin/plugin.json", import.meta.url));

// project のフォルダに書く project の指示のファイルの名前。coordinator と thread の prompt にも terms.ts の instructionsFile で差し込む
export const INSTRUCTIONS_FILE = "CLAUDE.md";

// command の plugin の名前（/pj:<name> の pj）。prompt と command の本文に差し込む名前（terms.ts の command・typedCommand）を、
// plugin.json の name から作り、写しを持たない
export const COMMANDS_PLUGIN_NAME: string = JSON.parse(readFileSync(COMMANDS_PLUGIN_MANIFEST, "utf8")).name;

// coordinator の command の plugin を展開する置き場。フォルダの名前は既存の project のため変えない
export function coordinatorPluginDir(projectDir: string): string {
  return `${projectDir}/coordinator-plugin`;
}

// coordinator の skill の一覧で説明を残す skill のファイルの雛形
export function coordinatorSkillsTemplate(): string {
  return `${TEMPLATES}/coordinator-skills.txt`;
}

// 新しい project のフォルダに、coordinator が読む project の指示（CLAUDE.md）を雛形の {{name}} を project の名前にして書く
export function writeProjectInstructions(projectDir: string, name: string): void {
  const template = readFileSync(`${TEMPLATES}/CLAUDE.md`, "utf8").replace(/\n+$/, "");
  writeFileSync(`${projectDir}/${INSTRUCTIONS_FILE}`, `${template.split("{{name}}").join(name)}\n`);
}

// coordinator の /pj:<name> の command（name は拡張子なし）を、project ごとの plugin に展開する。説明（description）と引数の例
// （argumentHint）は中核が command の雛形から取り出して渡し、ここで Claude Code の command の front matter の形にする。
// command の本文は {bin}・{project} の絶対パスを持つので、project ごとに展開した plugin を渡す。Claude Code が command の本文で
// 置き換えるのは ${CLAUDE_PLUGIN_ROOT} などだけで、そこから組んだパスは許可の Bash(<bin>/handoff *) に前方一致しない。
// 開き直す前の coordinator が起動時に読み込んだ plugin とは分ける。中身が変わらなければ置き換えない（right-sidebar の Docs タブは
// .local の Markdown を更新の新しい順に並べるので、開くたびに command が上に出ないように）。本文を渡さなくなった command の古い
// 展開が残らないよう、丸ごと作り直して比べる
export function writeCoordinatorCommands(projectDir: string, commands: CoordinatorCommand[]): void {
  const pluginDir = coordinatorPluginDir(projectDir);
  const newPluginDir = mkdtempSync(`${projectDir}/.coordinator-plugin.`);
  mkdirSync(`${newPluginDir}/.claude-plugin`);
  mkdirSync(`${newPluginDir}/commands`);
  copyFileSync(COMMANDS_PLUGIN_MANIFEST, `${newPluginDir}/.claude-plugin/plugin.json`);
  for (const command of commands) writeFileSync(`${newPluginDir}/commands/${command.name}.md`, commandFileOf(command));
  if (sameTree(newPluginDir, pluginDir)) {
    rmSync(newPluginDir, { recursive: true });
  } else {
    rmSync(pluginDir, { recursive: true, force: true });
    renameSync(newPluginDir, pluginDir);
  }
}

// Claude Code の command のファイル。front matter の argument-hint は JSON の文字列の形で書く（空白や [ を含む値を 1 つの値として読ませる）
function commandFileOf({ description, argumentHint, text }: CoordinatorCommand): string {
  const hint = argumentHint === null ? "" : `argument-hint: ${JSON.stringify(argumentHint)}\n`;
  return `---\ndescription: ${description}\n${hint}---\n\n${text}`;
}

// フォルダの中のファイルの相対パスとバイト列、フォルダの相対パス（下のフォルダもたどる）。diff -rq で比べるのと同じ結果にする
function treeOf(dir: string): Map<string, Buffer | null> {
  const tree = new Map<string, Buffer | null>();
  const walk = (rel: string) => {
    for (const entry of readdirSync(`${dir}/${rel}`, { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        tree.set(path, null);
        walk(path);
      } else {
        tree.set(path, readFileSync(`${dir}/${path}`));
      }
    }
  };
  walk("");
  return tree;
}

function sameTree(a: string, b: string): boolean {
  if (!isDirectory(b)) return false;
  const left = treeOf(a);
  const right = treeOf(b);
  if (left.size !== right.size) return false;
  for (const [path, bytes] of left) {
    if (!right.has(path)) return false;
    const other = right.get(path) ?? null;
    if (bytes === null || other === null ? bytes !== other : !bytes.equals(other)) return false;
  }
  return true;
}
