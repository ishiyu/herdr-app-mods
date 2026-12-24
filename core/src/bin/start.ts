// thread を 1 本起動する: threads/<id>/ を採番して作り、そこで claude を hc の terminal として起動する。coordinator が呼ぶ。
// 入口は拡張子の無い start（open が書く許可の規則 Bash(<bin>/start *)、message・handoff の "$MOD_DIR/bin/start" がパスを名前で
// 指すため）で、import されたら動く。
//
// --chrome: Claude in Chrome（ブラウザの操作）を有効にして起動する。付けなければ切る。指定は thread.json の chrome に残し、
//           message の再開と引き継ぎも同じ指定で起こす
// --lean:   定期実行を続ける常駐の thread 向けに、skill の一覧・Agent・AskUserQuestion・claude-artifacts を読み込まずに起動し、
//           起動直後の context を小さくする（skill と subagent は使えなくなる）。指定は thread.json の lean に残し、message の
//           再開と引き継ぎも同じ指定で起こす
// --repo:   thread が作業する repo（元の checkout か worktree のパス。繰り返せる）。thread の prompt に、その repo の thread 用の
//           決まりを写す。付けなければ project を置いた repo の分を写す。写した repo は thread.json の repos に残し、message の
//           引き継ぎも同じ repo で起こす
// --handoff-from: message が引き継ぎで起動するときに、引き継ぎ元の thread の id を渡す。brief の末尾に添える「動いている thread」に
//           載せない（引き継ぎ元は起動の後に止める）
//
// brief の末尾には、起動の時点で同じ project で動いている thread（lib/concurrent-threads.ts）を添える。無ければ何も足さない
//
// usage: start <project のフォルダ> <題名> <brief のファイル> [--model opus|sonnet] [--chrome] [--lean] [--repo <パス>]... [--handoff-from <id>]
// stdout (成功時): KEY=VALUE 行
//   THREAD_ID= / TERMINAL= / DIR=
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useClaudeConfigOf } from "../lib/claude-config.ts";
import { reject, usage } from "../lib/cli.ts";
import { utcStamp } from "../lib/clock.ts";
import { concurrentThreadsSection } from "../lib/concurrent-threads.ts";
import { jqRaw } from "../lib/jq.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { launchThread, threadEffort } from "../lib/launch-thread.ts";
import { newThreadDir } from "../lib/new-thread-dir.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { repoCheckoutOf } from "../lib/repo-checkout.ts";
import { renderPrompt } from "./render-prompt.ts";

// prompt の {bin} と許可の規則・hook の command のパスを作る。本体の .ts の場所から決めるので、古いパス（repo の symlink
// project-threads/bin/start）から呼んでも実体（core/src/bin）になる。prompt と settings は同じ値から作るので食い違わない
const MOD_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

const USAGE = ["<project のフォルダ> <題名> <brief のファイル> [--model opus|sonnet] [--chrome] [--lean] [--repo <パス>]... [--handoff-from <id>]"];

type Args = { project: string; title: string; brief: string; model: string; chrome: boolean; lean: boolean; repos: string[]; handoffFrom: string };

function parseArgs(args: string[]): Args {
  if (args.length < 3 || !isFileOrThrow(`${args[0]}/project.json`) || args[1] === "") usage(USAGE);
  // symlink を解かない。is_claude_with などが起動引数の prompt のパスを比べるので、呼び出し側が渡したパスのまま使う
  const parsed: Args = { project: resolve(args[0]), title: args[1], brief: args[2], model: "opus", chrome: false, lean: false, repos: [], handoffFrom: "" };
  for (let i = 3; i < args.length; i++) {
    const value = args[i + 1];
    switch (args[i]) {
      case "--model":
        if (value === undefined) usage(USAGE);
        parsed.model = value;
        i++;
        break;
      case "--chrome":
        parsed.chrome = true;
        break;
      case "--lean":
        parsed.lean = true;
        break;
      case "--repo":
        if (value === undefined || value === "") usage(USAGE);
        parsed.repos.push(value);
        i++;
        break;
      case "--handoff-from":
        if (value === undefined || !/^t[0-9]+$/.test(value)) usage(USAGE);
        parsed.handoffFrom = value;
        i++;
        break;
      default:
        usage(USAGE);
    }
  }
  if (parsed.model !== "opus" && parsed.model !== "sonnet") usage(USAGE);
  return parsed;
}

// bash の [[ -s ]] と同じく、在って空でない。無い・途中がフォルダでないものは空とみなし、ほかの失敗（権限が無いなど）は投げる
function hasContent(path: string): boolean {
  try {
    return statSync(path).size > 0;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

// 会話の id。テストの偽物の uuidgen が PATH から効くよう、外の uuidgen を起動する。macOS の uuidgen は大文字で返すので小文字にする
function newSessionId(): string {
  const result = spawnSync("uuidgen", [], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`uuidgen が終了コード ${result.status} で終わりました`);
  return result.stdout.replace(/\n+$/, "").toLowerCase();
}

function main(args: string[]): void {
  const a = parseArgs(args);
  if (!hasContent(a.brief)) reject(`brief のファイルが無いか空です: ${a.brief}`);
  // project が Claude の設定フォルダを持つなら、会話の記録などをそこで引き、子の claude も同じアカウントで動かす
  useClaudeConfigOf(a.project);
  // jq -er '.name' と同じく、無い・null・false なら失敗する
  const name = readProjectConfig(`${a.project}/project.json`).name;
  if (name === undefined || name === null || name === false) throw new Error(`${a.project}/project.json に name がありません`);

  // repo 固有の決まりは元の checkout の .local にある（worktree には無い）ので、渡されたパスを元の checkout に直す。重ねない
  const repos: string[] = [];
  for (const path of a.repos.length === 0 ? [a.project] : a.repos) {
    const repo = repoCheckoutOf(path);
    if (repo === null) reject(`thread を起動していません。thread 用の決まりを写す repo のパスが git の repo ではありません: ${path}`);
    if (!repos.includes(repo)) repos.push(repo);
  }

  const id = newThreadDir(a.project);
  if (id === null) process.exit(1);
  const dir = `${a.project}/threads/${id}`;

  copyFileSync(a.brief, `${dir}/brief.md`);
  // brief.md にも書く。最初のメッセージが取り消されたとき、thread は brief.md を読んで着手する
  appendFileSync(`${dir}/brief.md`, concurrentThreadsSection(a.project, a.handoffFrom === "" ? [id] : [id, a.handoffFrom]));
  // 決まりのフォルダは _lib.sh の RULES_DIR と同じ置き場。XDG_CONFIG_HOME を見るのは、テストに手元のファイルを読ませないため
  const rulesDir = `${process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`}/local-projects`;
  writeFileSync(`${dir}/system-prompt.md`, renderPrompt(`${MOD_DIR}/prompts/thread.md`, { bin: `${MOD_DIR}/bin`, project: a.project, rulesDir, repos }));
  // 会話の id を起動時に決めておく。terminal が消えた後に message が --resume で起こすときに使う
  const session = newSessionId();

  const terminal = launchThread({
    dir,
    bin: `${MOD_DIR}/bin`,
    model: a.model,
    chrome: a.chrome,
    lean: a.lean,
    display: `${jqRaw(name)}/${id} ${a.title}`,
    // bash の $(cat …) と同じく、末尾の改行を全部落とす
    message: readFileSync(`${dir}/brief.md`, "utf8").replace(/\n+$/, ""),
    session,
    extraArgs: ["--session-id", session],
  });
  if (terminal === null) {
    // 起動できなかった thread を一覧に残さない。消さずに .deleted/ へ移し、id を次の起動に使い直させない。止められなかった
    // claude が残っていると、同じ id の別の thread のフォルダで動き、その thread の報告を上書きする（mail-notify の t164）
    mkdirSync(`${a.project}/threads/.deleted`, { recursive: true });
    renameSync(dir, `${a.project}/threads/.deleted/${id}`);
    process.exit(1);
  }

  // effort は起動した値を後から確かめられるように残す（一覧には出さない）。書けなければ投げる（起動した claude は止めない）
  writeJsonFile(`${dir}/thread.json`, {
    id,
    title: a.title,
    model: a.model,
    effort: threadEffort(a.model),
    chrome: a.chrome,
    lean: a.lean,
    repos,
    sessionId: session,
    terminal,
    startedAt: utcStamp(new Date()),
  });

  console.log(`THREAD_ID=${id}`);
  console.log(`TERMINAL=${terminal}`);
  console.log(`DIR=${dir}`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`start: ${(e as Error).message}`);
  process.exit(1);
}
