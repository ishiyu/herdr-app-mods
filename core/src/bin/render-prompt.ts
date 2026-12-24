// prompt の雛形の印を置き換える。open・handoff・start が renderPrompt を import して書く。
// 多バイトの字は 1 字として扱う。出力のバイト列は tests/render-prompt.test.mjs の期待に固定してある。
//
// 印: {bin}・{project}・{rules_dir} はそのまま置き換える。{rules_repos} は repo の並び、{thread_rules} の行は thread 用の
// 決まりの節、{auto_memory} は project を置いた repo の auto-memory の索引のパス。写す物・索引が無ければその行ごと書かない
import { readFileSync } from "node:fs";
import { isFileOrThrow } from "../lib/project-config.ts";
import { repoCheckoutOf } from "../lib/repo-checkout.ts";
import { isBlank } from "../lib/text.ts";
import { policyPathsOf } from "../state.js";

export type Context = {
  bin: string;
  project: string;
  // 決まりのフォルダ（rules-dir.ts の rulesDir）。設定のフォルダの名前を 1 か所で決めるため、ここで組み立て直さない
  rulesDir: string;
  // thread 用の決まりを写す repo の元の checkout
  repos: string[];
};

// bash の $(…) と同じく、末尾の改行をすべて落とす
function stripTrailingNewlines(text: string): string {
  return text.replace(/\n+$/, "");
}

// 指定の文字列をそのまま入れる。String.prototype.replace の置き換え先の $& などを解釈させない
function replaceAll(text: string, mark: string, value: string): string {
  return text.split(mark).join(value);
}

// 印を含む行を、行ごと value にする。value が空ならその行を書かない
function replaceLinesWith(text: string, mark: string, value: string): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes(mark)) kept.push(line);
    else if (value !== "") kept.push(value);
  }
  return kept.join("\n");
}

// 決まりのファイルの中身を、thread の prompt に写す形にする。説明のコメント（<!-- … -->）と 1 段目の見出し（ファイルの題名）を
// 除き、本文のある欄だけを、見出しを 2 段下げて書く（prompt の中の節の下に置くため）。欄の前後の空行は詰める。
// 本文のある欄が無ければ空を返す
export function rulesSectionsOf(content: string): string {
  const lines = content.split("\n");
  // 最後の行に改行が無くても 1 行に数え、改行で終わるファイルの後ろの空は数えない
  if (lines.at(-1) === "") lines.pop();
  let inComment = false;
  let heading = "";
  let body = "";
  let blanks = "";
  let out = "";
  for (let line of lines) {
    let text = "";
    for (;;) {
      if (inComment) {
        const end = line.indexOf("-->");
        if (end < 0) {
          line = "";
          break;
        }
        line = line.slice(end + "-->".length);
        inComment = false;
      }
      const start = line.indexOf("<!--");
      if (start < 0) {
        text += line;
        break;
      }
      text += line.slice(0, start);
      line = line.slice(start + "<!--".length);
      inComment = true;
    }
    if (text.startsWith("# ")) continue;
    if (text.startsWith("## ")) {
      if (body !== "") out += `${heading}${body}\n\n`;
      heading = `##${text}\n\n`;
      body = "";
      blanks = "";
    } else if (isBlank(text)) {
      if (body !== "") blanks += "\n";
    } else {
      if (text.startsWith("###")) text = `##${text}`;
      if (body !== "") body += `\n${blanks}`;
      body += text;
      blanks = "";
    }
  }
  if (body !== "") out += `${heading}${body}\n\n`;
  return out.endsWith("\n\n") ? out.slice(0, -2) : out;
}

function rulesSectionsOfFile(path: string): string {
  return isFileOrThrow(path) ? rulesSectionsOf(readFileSync(path, "utf8")) : "";
}

// thread の prompt の末尾に置く「決まり」の節。全 project 共通の thread 用の決まりと、repo ごとの repo 固有の thread 用の決まり。
// 写す物が 1 つも無ければ空を返す
function threadRulesSection(rulesDir: string, repos: string[]): string {
  let out = "";
  const common = rulesSectionsOfFile(`${rulesDir}/thread-rules.md`);
  if (common !== "") out += `\n### 全 project 共通\n\n${common}\n`;
  for (const repo of repos) {
    const path = policyPathsOf(repo, "repo-thread-rules.md").find(isFileOrThrow);
    const body = path === undefined ? "" : rulesSectionsOfFile(path);
    if (body !== "") out += `\n### repo 固有: ${repo}\n\n${body}\n`;
  }
  return out === "" ? "" : `\n## 決まり\n${out.slice(0, -1)}`;
}

// Claude Code が auto-memory の索引を置くフォルダの名前。元の checkout のパスの英数字以外を、1 字（コードポイント）ずつ - にする
export function memoryDirNameOf(checkout: string): string {
  return checkout.replace(/[^0-9A-Za-z]/gu, "-");
}

// <フォルダ> を置いた repo の auto-memory の索引のパス。thread は起動で auto-memory を切るので、prompt にパスを書いて要る場面で読ませる。
// 索引が無い・git の repo でなければ null
function autoMemoryIndexOf(dir: string): string | null {
  const checkout = repoCheckoutOf(dir);
  if (checkout === null) return null;
  const configDir = process.env.CLAUDE_CONFIG_DIR || `${process.env.HOME}/.claude`;
  const index = `${configDir}/projects/${memoryDirNameOf(checkout)}/memory/MEMORY.md`;
  return isFileOrThrow(index) ? index : null;
}

// 雛形 src の印を置き換えた prompt を返す（末尾に改行 1 つ）。置き換えは上から順に行い、前の置き換えで入った印も後の置き換えの対象になる
export function renderPrompt(src: string, ctx: Context): string {
  let text = stripTrailingNewlines(readFileSync(src, "utf8"));
  text = replaceAll(text, "{bin}", ctx.bin);
  text = replaceAll(text, "{project}", ctx.project);
  text = replaceAll(text, "{rules_dir}", ctx.rulesDir);
  // 元のファイルでは 1 つの `{rules_repos}` と書くので、repo ごとに ` で囲んで ・ でつなぐ
  text = replaceAll(text, "{rules_repos}", ctx.repos.join("`・`"));
  if (text.includes("{thread_rules}")) {
    text = replaceLinesWith(text, "{thread_rules}", threadRulesSection(ctx.rulesDir, ctx.repos));
  }
  if (text.includes("{auto_memory}")) {
    const index = autoMemoryIndexOf(ctx.project);
    text = index === null ? replaceLinesWith(text, "{auto_memory}", "") : replaceAll(text, "{auto_memory}", index);
  }
  return `${text}\n`;
}
