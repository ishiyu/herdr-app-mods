// 一覧（main.js）の質問の画面の回答欄から、user の答えを coordinator に送る。一覧が mod の exec で入口の answer を呼ぶ。
// 送るのは「<id> は <答え>（一覧の回答欄から）」の 1 行（一覧が組み立てる）で、user が coordinator のチャットに打ったのと同じ
// 素の入力として届ける。coordinator は prompt の「user に判断を仰ぐ」の決まりで受け、message で thread に送る（question.md は
// message が回答済みにする）。複数行は Claude Code が貼り付けた文として包むので、組んだ 1 行を受ける形は 1 行でなければ送らない。
// 入口は拡張子の無い answer（薄い bash。mod の exec の PATH に bun が無いため）で、この本体を bun で起こす。
//
// --value の形は回答欄の文をそのまま受け、一覧と同じ answerLine（answer.js）で 1 行に組む（複数行は「 / 」でつなぐ）。answer.js を使えない Tern のプラグイン
// （Luau）のための形で、一覧（mod・TUI）は組んだ 1 行を渡すいまの形を使う。
//
// usage: answer <project のフォルダ> <thread の id> <送る 1 行>
//        answer <project のフォルダ> <thread の id> --value <回答欄の文>
// 終了コード 0 で送った。送らなかったときは理由と対応を stderr に出して 1 を返す（一覧がそのまま出す）
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { answerLine } from "../answer.js";
import { isClaudeWith, sendNowKeepingDraft } from "../lib/claude-terminal.ts";
import { reject, usage } from "../lib/cli.ts";
import { utcStamp } from "../lib/clock.ts";
import { hostSendUnsigned } from "../lib/host.ts";
import { jqField, jqRawOrEmpty } from "../lib/jq.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";

const USAGE = ["<project のフォルダ> <thread の id> <送る 1 行>", "<project のフォルダ> <thread の id> --value <回答欄の文>"];

function main(args: string[]): void {
  const byValue = args[2] === "--value";
  if (args.length !== (byValue ? 4 : 3) || !isFileOrThrow(`${args[0]}/project.json`)) usage(USAGE, { exitCode: 1 });
  // bash の cd "$1" && pwd と同じく symlink を解かない。coordinator の起動引数の prompt のパスと比べるため
  const projectDir = resolve(args[0]);
  const threadId = args[1];
  const dir = `${projectDir}/threads/${threadId}`;
  if (!/^t[0-9]+$/.test(threadId) || !isFileOrThrow(`${dir}/thread.json`)) {
    reject(`thread ${threadId} がありません（${dir}/thread.json が無い）`);
  }
  // 回答欄の文の改行は answerLine が「 / 」でつなぐので、--value の文には 1 行の確かめを掛けない
  const line = byValue ? answerLine(threadId, args[3]) : args[2];
  if (line === null) reject("回答欄の文が空なので、送っていません");
  const prefix = `${threadId} は `;
  if (!byValue && (!line.startsWith(prefix) || line.length === prefix.length || line.includes("\n"))) {
    reject(`送る文は「${threadId} は …」の 1 行にしてください`);
  }
  // 回答済み・片付け済みの質問への答えを送ると、coordinator は済んだ件を thread に送り直す
  if (!isFileOrThrow(`${dir}/question.md`)) reject(`${threadId} の質問は回答済みか片付け済みなので、送っていません`);

  // hc は送り手の HC_TERMINAL_ID があると本文を <hc from="…"> で包み、coordinator はそれを user の指示として扱わない。
  // mod から呼ぶと無いが、terminal の中から手で呼んだときも包ませない
  hostSendUnsigned();

  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  if (coordinator === "") reject("この project の coordinator が記録にありません。coordinator を開いてから送ってください");
  // 相手が claude でないと、hc send は本文をシェルのコマンドとして実行させてしまう
  const running = isClaudeWith(coordinator, `${projectDir}/coordinator-prompt.md`);
  if (running === "stopped") {
    reject(`coordinator（terminal ${coordinator}）が動いていないので、送っていません。coordinator を開き直してから送ってください`);
  }
  if (running === "unreadable") {
    reject(`hc から coordinator（terminal ${coordinator}）の状態を読めなかったので、送っていません。少し待って送り直してください`);
  }

  const sent = sendNowKeepingDraft(coordinator, line);
  if (sent === "blocked") {
    reject("coordinator が許可の確認で止まっているので、送っていません。coordinator の画面で答えてから送り直してください");
  }
  if (sent === "failed") {
    reject(`coordinator（terminal ${coordinator}）に送れませんでした。coordinator の画面で届いていないことを確かめてから送り直してください`);
  }
  // 一覧から送った答えの記録。coordinator は、一覧から送った答えと同じ形で別のプロセスが送った文を見分けられないので、
  // 後から突き合わせられるようにする
  appendFileSync(`${dir}/answers.log`, `${utcStamp(new Date())}\t${line}\n`);
  console.log(`送信 → coordinator (${coordinator})`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`answer: ${(e as Error).message}`);
  process.exit(1);
}
