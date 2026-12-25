// prompt の雛形の印を置き換える。open・handoff・start が renderPrompt を import して書く。
// 多バイトの字は 1 字として扱う。出力のバイト列は tests/render-prompt.test.mjs の期待に固定してある。
//
// 印: {agent:<キー>}・{agent:<キー>:<引数>} は agent の実装が返す語（AgentTerms）、{monitor_lines} の行は監視の部品が返す行
// （expandPartMarks）。{bin}・{project}・{rules_dir} はそのまま置き換える。{rules_repos} は repo の並び、{thread_rules} の行は thread 用の
// 決まりの節、{repo_memory_index} は project を置いた repo の agent のメモの索引のパス。写す物・索引が無ければその行ごと書かない
import { readFileSync } from "node:fs";
import { type AgentTerms, agentTerms, repoMemoryIndexOf } from "../lib/agent/agent.ts";
import { monitors, type RegisteredMonitor } from "../lib/monitor.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import { repoCheckoutOf } from "../lib/repo-checkout.ts";
import { isBlank } from "../lib/text.ts";
import { policyPathOf } from "../state.js";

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

const PART_MARK = /\{agent:([A-Za-z]+)(?::([^{}]+))?\}/g;
const ONLY_PART_MARK = /^\{agent:[A-Za-z]+(?::[^{}]+)?\}$/;
const MONITOR_LINES = "{monitor_lines}";

// 登録した監視の部品のうち、coordinator の prompt に行を返す部品の行を、登録の順に。load は単体テストが偽の登録を渡すため
export function monitorPromptLines(load: () => RegisteredMonitor[] = monitors): string[] {
  return load().flatMap(({ monitor }) => (monitor.coordinatorPromptLine === undefined ? [] : [monitor.coordinatorPromptLine]));
}

// 印 1 つの値。表に無いキー、文字列の値への引数、関数の値に引数なしは、雛形と実装のずれなので投げる（open・start の時点で止める）
function partValueOf(mark: string, key: string, arg: string | undefined, terms: AgentTerms): string {
  const value: unknown = Object.hasOwn(terms, key) ? terms[key as keyof AgentTerms] : undefined;
  if (typeof value === "string" && arg === undefined) return value;
  if (typeof value === "function" && arg !== undefined) return (value as (arg: string) => string)(arg);
  throw new Error(`prompt の雛形に知らない印 ${mark} があります`);
}

// 雛形の agent の語の印（{agent:<キー>}・{agent:<キー>:<引数>}）を terms の値に、{monitor_lines} だけの行を監視の部品が返す行
// （改行でつなぐ）にする。印だけの行（前後の空白を除くと印 1 つ）が空になったら、その行を書かない。文の途中の印は空の値なら空になる。
// {monitor_lines} の行はまるごと置き換わるので、ほかの文と同じ行にあれば、その文を黙って消さないよう投げる。
// 部品の登録を読めない・部品が投げたときは、理由を stderr に 1 行出して {monitor_lines} の行を書かずに進む（登録を読めなくても
// coordinator は開く。open の監視の常駐と同じ）。monitorLines は差し替えて確かめるための引数
export function expandPartMarks(text: string, terms: AgentTerms = agentTerms, monitorLines: () => string[] = monitorPromptLines): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (line.includes(MONITOR_LINES)) {
      if (line.trim() !== MONITOR_LINES) throw new Error(`prompt の雛形の ${MONITOR_LINES} が、ほかの文と同じ行にあります: ${line}`);
      let lines: string[];
      try {
        lines = monitorLines();
      } catch (e) {
        console.error(`監視の部品の登録を読めないので、coordinator の prompt に部品の知らせの受け方を書きません: ${(e as Error).message}`);
        continue;
      }
      if (lines.length > 0) kept.push(lines.join("\n"));
      continue;
    }
    const expanded = line.replace(PART_MARK, (mark, key: string, arg: string | undefined) => partValueOf(mark, key, arg, terms));
    if (ONLY_PART_MARK.test(line.trim()) && expanded.trim() === "") continue;
    kept.push(expanded);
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
    const body = rulesSectionsOfFile(policyPathOf(repo, "repo-thread-rules.md"));
    if (body !== "") out += `\n### repo 固有: ${repo}\n\n${body}\n`;
  }
  return out === "" ? "" : `\n## 決まり\n${out.slice(0, -1)}`;
}

// 雛形 src の印を置き換えた prompt を返す（末尾に改行 1 つ）。置き換えは上から順に行い、前の置き換えで入った印も後の置き換えの対象になる
// agent の語の印を最初に置き換えるので、差し込んだ段落の中の {bin}・{project} なども置き換わる
export function renderPrompt(src: string, ctx: Context): string {
  let text = stripTrailingNewlines(expandPartMarks(readFileSync(src, "utf8")));
  text = replaceAll(text, "{bin}", ctx.bin);
  text = replaceAll(text, "{project}", ctx.project);
  text = replaceAll(text, "{rules_dir}", ctx.rulesDir);
  // 元のファイルでは 1 つの `{rules_repos}` と書くので、repo ごとに ` で囲んで ・ でつなぐ
  text = replaceAll(text, "{rules_repos}", ctx.repos.join("`・`"));
  if (text.includes("{thread_rules}")) {
    text = replaceLinesWith(text, "{thread_rules}", threadRulesSection(ctx.rulesDir, ctx.repos));
  }
  if (text.includes("{repo_memory_index}")) {
    // project を置いた repo の索引。thread は起動で agent のメモを切るので、prompt にパスを書いて要る場面で読ませる。
    // git の repo でなければ索引も無い。索引を返さない agent も、索引が無いのと同じに扱う
    const checkout = repoCheckoutOf(ctx.project);
    const index = checkout === null ? null : repoMemoryIndexOf(checkout);
    text = index === null ? replaceLinesWith(text, "{repo_memory_index}", "") : replaceAll(text, "{repo_memory_index}", index);
  }
  return `${text}\n`;
}
