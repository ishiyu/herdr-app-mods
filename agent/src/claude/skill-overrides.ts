// 起動する claude の skill の一覧で、説明を残す skill のほかを名前だけにする settings（skillOverrides）と、thread の会話の記録から
// 覚える skill の名前。thread の起動（launch-thread.ts）と coordinator の起動（open.ts）が使う
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compareCodePoints, isReachableFile, visibleNames } from "../../../core/src/lib/agent-api.ts";
import { configDirInUse } from "./config-dir.ts";
import { linesContaining, readTranscriptAfter, transcriptOf } from "./transcript.ts";

type Settings = Record<string, unknown>;

const THREAD_SKILLS_TEMPLATE = fileURLToPath(new URL("templates/thread-skills.txt", import.meta.url));

// XDG_CONFIG_HOME・XDG_STATE_HOME を見るのは、テストに手元のファイルを読ませないため。bash の ${X:-…} と同じく空なら既定に戻す。
// 呼ぶたびに環境から決める（単体テストが 1 つのプロセスで置き場を替えるため）

// thread の skill の一覧で説明を残す skill を 1 行に 1 つ書いたファイル（user が手で書く）。載せていない skill は説明を外して名前だけに
// する。一覧の説明は thread の毎回の入力に載るので、新しく足した skill が何もしなくても入力を増やさないようにする。名前だけの skill も、
// 名前を指定すれば Skill ツールで呼べる
export function threadSkillsFile(): string {
  return `${process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`}/local-projects/thread-skills.txt`;
}

// thread の会話の記録の skill の一覧に出た名前（thread の起動が rememberThreadSkillNames で足す）。Claude Code の組み込みの skill は
// ファイルから列挙できないので、記録から覚える。覚える前（Claude Code の更新で増えた組み込みの skill を初めて見る thread）は説明つきで載る。
// coordinator（open）も読む（組み込みの skill は coordinator と thread で同じ）
export function threadSkillNamesSeenFile(): string {
  return `${process.env.XDG_STATE_HOME || `${process.env.HOME}/.local/state`}/local-projects/thread-skill-names.txt`;
}

// jq の \s（Oniguruma の Unicode の White_Space）。JavaScript の \s と違い U+0085 を含み、U+FEFF を含まない
const JQ_SPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const EDGE_SPACES = new RegExp(`^[${JQ_SPACE}]+|[${JQ_SPACE}]+$`, "gu");

// 名前のファイルの読み方（jq の split("\n") | map(sub("#.*"; "") | gsub("^\\s+|\\s+$"; "") | select(. != ""))）
export function namesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*/su, "").replace(EDGE_SPACES, ""))
    .filter((name) => name !== "");
}

// <フォルダ>/*/SKILL.md がファイル（symlink はたどる）のフォルダの名前。bash の glob と同じく . で始まる名前と読めない所は飛ばす
function skillFolders(dir: string): string[] {
  return visibleNames(dir).filter((name) => isReachableFile(`${dir}/${name}/SKILL.md`));
}

// <作業フォルダ> で起動する claude から見える skill のうち、<説明を残す skill のファイル> に無いものを名前だけ（name-only）にする
// skillOverrides を <settings> に足して返す。skillOverrides には全部をまとめて指定する書き方が無く、キーは skill の名前の完全一致
// だけなので、名前を集める。集めるのは user の skill・claude.ai から同期した skill（anthropic-skills:<名前>）・作業フォルダから git の
// 最上位までの .claude/skills（claude が起動時に読む範囲）・threadSkillNamesSeenFile。claude が使う名前は front matter の name ではなく
// フォルダ名。plugin の skill には skillOverrides が効かない。
// user 設定の skillOverrides に書かれた skill は渡さない。--settings の値が skill ごとに勝つので、user が隠した skill
// （user-invocable-only・off）を一覧に出してしまう。project の設定は作業フォルダの .claude のものだけが読まれ、thread と
// coordinator の作業フォルダには無い。名前が 1 つも無ければ settings をそのまま返す。
// 読めないファイルがあれば、<何の一覧> を組み立てられないことと <止めたことと対応> を stderr に出して null
export function withKeptSkills(settings: Settings, keepFile: string, workDir: string, what: string, stopped: string): Settings | null {
  const config = configDirInUse();
  const names: string[] = [...skillFolders(`${config}/skills`)];
  for (const bucket of visibleNames(`${config}/skills/synced`)) {
    for (const name of skillFolders(`${config}/skills/synced/${bucket}`)) names.push(`anthropic-skills:${name}`);
  }
  // claude が起動時に読む範囲: 作業フォルダから、.git がある（ファイルでもフォルダでも）フォルダか / まで。/ は空の d で見る
  for (let d = workDir; ; d = d.slice(0, d.lastIndexOf("/"))) {
    names.push(...skillFolders(`${d}/.claude/skills`));
    if (existsSync(`${d}/.git`) || d === "") break;
  }
  const userSettingsFile = isReachableFile(`${config}/settings.json`) ? `${config}/settings.json` : "/dev/null";
  const seenFile = isReachableFile(threadSkillNamesSeenFile()) ? threadSkillNamesSeenFile() : "/dev/null";
  let skip: Set<string>;
  let seen: string[];
  try {
    const keep = namesOf(readFileSync(keepFile, "utf8"));
    seen = namesOf(readFileSync(seenFile, "utf8"));
    const userText = readFileSync(userSettingsFile, "utf8");
    // jq の --slurpfile と同じく、空のファイルは値が無い（skillOverrides も無い）とみなす
    const user: unknown = userText.trim() === "" ? null : JSON.parse(userText);
    const overrides = (user as { skillOverrides?: unknown } | null)?.skillOverrides ?? null;
    if (overrides !== null && overrides !== false && (typeof overrides !== "object" || Array.isArray(overrides))) {
      throw new Error(`${userSettingsFile} の skillOverrides がオブジェクトではありません`);
    }
    skip = new Set([...keep, ...Object.keys(overrides || {})]);
  } catch (e) {
    console.error((e as Error).message);
    console.error(`${what}を組み立てられない（${keepFile}・${userSettingsFile}・${seenFile} のどれかを読めない）ので、${stopped}`);
    return null;
  }
  const nameOnly = [...new Set([...names, ...seen])].sort(compareCodePoints).filter((name) => !skip.has(name));
  if (nameOnly.length === 0) return settings;
  return { ...settings, skillOverrides: Object.fromEntries(nameOnly.map((name) => [name, "name-only"])) };
}

// thread の起動の settings に、threadSkillsFile の skill のほかを名前だけにする skillOverrides を足して返す。
// ファイルが無ければ templates/thread-skills.txt の雛形から作る。出力（stderr）は coordinator が読む。起動を止めるなら null
export function withThreadSkills(settings: Settings, dir: string): Settings | null {
  const file = threadSkillsFile();
  if (!existsSync(file)) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(THREAD_SKILLS_TEMPLATE, file);
    } catch (e) {
      console.error((e as Error).message);
      console.error(
        `thread の skill の一覧で説明を残す skill のファイル（${file}）を雛形から作れないので、thread を起動していません。このことを user に 1 行で伝えてください。`,
      );
      return null;
    }
    console.error(
      `thread の skill の一覧で説明を残す skill のファイルが無かったので、雛形から ${file} を作りました（載せていない skill は名前だけになります）。このことを user に 1 行で伝えてください。`,
    );
  }
  return withKeptSkills(settings, file, dir, "thread の skill の一覧", "thread を起動していません。このことを user に 1 行で伝えてください。");
}

// 会話の記録の、先頭から <バイト数> より後ろ（tail -c +<バイト数 + 1> と同じくバイトで数える）の skill の一覧に出た名前のうち、
// threadSkillNamesSeenFile に無いものを、コードポイントの順に 1 行ずつ足す。記録が無い・書けなければ理由を stderr に出して false
export function rememberThreadSkillNames(session: string, offset: number): boolean {
  const transcript = transcriptOf(session);
  if (transcript === null) return false;
  const file = threadSkillNamesSeenFile();
  try {
    const seen = isReachableFile(file) ? readFileSync(file, "utf8") : "";
    mkdirSync(dirname(file), { recursive: true });
    const known = new Set(seen.split("\n"));
    const listed = new Set<string>();
    // 記録には 1 行が数 MB の行があるので、skill の一覧の行だけを取り出してから読む
    for (const text of linesContaining(readTranscriptAfter(transcript, offset), ['"skill_listing"'])) {
      let line: unknown;
      try {
        line = JSON.parse(text);
      } catch {
        // 書きかけの行は JSON として読めないので飛ばす（jq の fromjson? と同じ）
        continue;
      }
      const row = line as { type?: unknown; attachment?: { type?: unknown; names?: unknown } | null } | null;
      if (row?.type !== "attachment" || row.attachment?.type !== "skill_listing") continue;
      const names = row.attachment.names;
      if (!Array.isArray(names)) continue;
      for (const name of names) if (typeof name === "string") listed.add(name);
    }
    const added = [...listed].sort(compareCodePoints).filter((name) => !known.has(name));
    // 手で置いたファイルの最後の行に改行が無ければ、続けて書かないよう先に改行を足す
    const separator = added.length > 0 && seen !== "" && !seen.endsWith("\n") ? "\n" : "";
    // 足す名前が無くても開く（bash の >> と同じく、書けないファイルなら失敗する）
    appendFileSync(file, separator + added.map((name) => `${name}\n`).join(""));
  } catch (e) {
    console.error((e as Error).message);
    return false;
  }
  return true;
}
