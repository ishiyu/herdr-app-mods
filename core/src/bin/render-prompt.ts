// prompt の雛形の印を置き換えて書き出す。open は coordinator の prompt と command 7 個を、1 回の node の起動で書く
// （node の起動は 1 回 30〜50 ms かかり、雛形ごとに起動すると縮めた分を食う）。start と handoff は 1 組で呼ぶ。
// 出力は、前の bash の版（_lib.sh の render_prompt）を UTF-8 の locale で呼んだときとバイト単位で同じにしてある。
//
// usage: node render-prompt.ts <bin のフォルダ> <project のフォルダ> <決まりのフォルダ> <repo の数> [<repo>...] <元> <先> [<元> <先>...]
//   印: {bin}・{project}・{rules_dir} はそのまま置き換える。{rules_repos} は <repo> の並び、{thread_rules} の行は thread 用の
//   決まりの節、{auto_memory} は project を置いた repo の auto-memory の索引のパス。写す物・索引が無ければその行ごと書かない
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { policyPathsOf } from "../state.js";

export type Context = {
  bin: string;
  project: string;
  // 決まりのフォルダ（_lib.sh の RULES_DIR）。設定のフォルダの名前を 1 か所で決めるため、ここで組み立て直さない
  rulesDir: string;
  // thread 用の決まりを写す repo の元の checkout
  repos: string[];
};

// bash の $(…) と同じく、末尾の改行をすべて落とす
function stripTrailingNewlines(text: string): string {
  return text.replace(/\n+$/, "");
}

// 前の bash の版の [[:space:]]（macOS の UTF-8 の locale）に入る字。JavaScript の \s と違い U+FEFF を含まない
const NOT_SPACE = /[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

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

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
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
    } else if (!NOT_SPACE.test(text)) {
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
  return isFile(path) ? rulesSectionsOf(readFileSync(path, "utf8")) : "";
}

// thread の prompt の末尾に置く「決まり」の節。全 project 共通の thread 用の決まりと、repo ごとの repo 固有の thread 用の決まり。
// 写す物が 1 つも無ければ空を返す
function threadRulesSection(rulesDir: string, repos: string[]): string {
  let out = "";
  const common = rulesSectionsOfFile(`${rulesDir}/thread-rules.md`);
  if (common !== "") out += `\n### 全 project 共通\n\n${common}\n`;
  for (const repo of repos) {
    const path = policyPathsOf(repo, "repo-thread-rules.md").find(isFile);
    const body = path === undefined ? "" : rulesSectionsOfFile(path);
    if (body !== "") out += `\n### repo 固有: ${repo}\n\n${body}\n`;
  }
  return out === "" ? "" : `\n## 決まり\n${out.slice(0, -1)}`;
}

// Claude Code が auto-memory の索引を置くフォルダの名前。元の checkout のパスの英数字以外を、1 字（コードポイント）ずつ - にする
export function memoryDirNameOf(checkout: string): string {
  return checkout.replace(/[^0-9A-Za-z]/gu, "-");
}

// <フォルダ> を含む git の repo の元の checkout（worktree なら main の側）。git の repo でなければ null
function repoCheckoutOf(dir: string): string | null {
  let common: string;
  try {
    common = execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (e) {
    // git が 0 でない終了コードで終わったのは repo の外。git を起動できないのは失敗として返す
    if (typeof (e as { status?: unknown }).status === "number") return null;
    throw e;
  }
  common = stripTrailingNewlines(common);
  const slash = common.lastIndexOf("/");
  return slash < 0 ? common : common.slice(0, slash);
}

// <フォルダ> を置いた repo の auto-memory の索引のパス。thread は起動で auto-memory を切るので、prompt にパスを書いて要る場面で読ませる。
// 索引が無い・git の repo でなければ null
function autoMemoryIndexOf(dir: string): string | null {
  const checkout = repoCheckoutOf(dir);
  if (checkout === null) return null;
  const configDir = process.env.CLAUDE_CONFIG_DIR || `${process.env.HOME}/.claude`;
  const index = `${configDir}/projects/${memoryDirNameOf(checkout)}/memory/MEMORY.md`;
  return isFile(index) ? index : null;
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

const USAGE =
  "usage: node render-prompt.ts <bin のフォルダ> <project のフォルダ> <決まりのフォルダ> <repo の数> [<repo>...] <元> <先> [<元> <先>...]";

function main(args: string[]): void {
  const [bin, project, rulesDir, count, ...rest] = args;
  if (count === undefined || !/^[0-9]+$/.test(count)) throw new Error(`repo の数がありません: ${count ?? "（引数が足りない）"}\n${USAGE}`);
  const repos = rest.slice(0, Number(count));
  const pairs = rest.slice(Number(count));
  if (repos.length < Number(count)) throw new Error(`repo が ${count} 個に足りません\n${USAGE}`);
  if (pairs.length === 0 || pairs.length % 2 !== 0) throw new Error(`元と先の組がそろっていません: ${pairs.join(" ")}\n${USAGE}`);
  const ctx: Context = { bin, project, rulesDir, repos };
  for (let i = 0; i < pairs.length; i += 2) writeFileSync(pairs[i + 1], renderPrompt(pairs[i], ctx));
}

// node は import.meta.url を symlink を解いたパスにし、process.argv[1] は解かない。呼ぶパスに symlink が入っても
// main を呼ぶよう、実体のパスどうしで比べる（呼ばれないと何も書かずに 0 で終わり、呼び出し側が気づけない）。
// argv[1] が無い（node -e・REPL から import した）ときは CLI ではないので比べない。同じ判定が umbrella-status.mjs・select-tests.mjs にある
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`render-prompt: ${(e as Error).message}`);
    process.exit(1);
  }
}
