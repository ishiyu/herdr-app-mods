// thread の未回答の質問（threads/<id>/question.md）を回答済みにする: threads/<id>/questions/<時刻>.md へ移し、
// 末尾に回答か結末を足す。一覧は question.md のある thread に「質問」を出すので、移すと一覧から消える。
// 質問は coordinator が thread の blocked / needs-you の報告を受けて Write で書くか、自分で立てた問いを ask で置く。
// message（答えを送ったとき。--answer に送った本文）と report（thread が done を報告したとき）が呼ぶほか、
// 答えを送らずに済ませる件（thread を止めて終わりにした、ask の質問だけの行に答えが出た、など）では coordinator が結末を書いて呼ぶ。
// 入口は拡張子の無い close-question（open が書く許可の規則と message・report の呼び出しがパスを名前で指すため）で、import されたら動く。
//
// usage: close-question <project のフォルダ> <thread の id> <結末>
//        close-question <project のフォルダ> <thread の id> --answer <thread に送った本文>
import { appendFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { reject, usage } from "../lib/cli.ts";
import { isFileOrThrow } from "../lib/project-config.ts";

const USAGE = ["<project のフォルダ> <thread の id> (<結末> | --answer <thread に送った本文>)"];

function main(args: string[]): void {
  // 本文を付け忘れた --answer を、結末の文として受けない
  const answered = args.length === 4 && args[2] === "--answer";
  if (!((args.length === 3 && args[2] !== "--answer") || answered)) usage(USAGE);
  if (!isFileOrThrow(`${args[0]}/project.json`)) usage(USAGE);
  const projectDir = resolve(args[0]);
  const threadId = args[1];
  const dir = `${projectDir}/threads/${threadId}`;
  if (!/^t[0-9]+$/.test(threadId) || !isFileOrThrow(`${dir}/thread.json`)) {
    reject(`thread ${threadId} がありません（${dir}/thread.json が無い）`);
  }
  const heading = answered ? "回答" : "結末";
  const text = answered ? args[3] : args[2];
  if (text === "") reject(`${heading}が空です`);

  const question = `${dir}/question.md`;
  // 同じ件で 2 回呼ばれても（message の後に coordinator が手で呼んだ、など）失敗にしない
  if (!isFileOrThrow(question)) {
    console.log(`thread ${threadId} に未回答の質問はありません（${question} が無い）`);
    return;
  }

  // UTC の秒までの YYYYMMDDTHHMMSSZ。名前の順が閉じた順になる
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  mkdirSync(`${dir}/questions`, { recursive: true });
  let dest = `${dir}/questions/${now}.md`;
  // 同じ秒に 2 回閉じても前の記録を上書きしない
  for (let i = 2; existsSync(dest); i++) dest = `${dir}/questions/${now}-${i}.md`;
  // 先に移してから回答を足す。一覧は question.md が消えた時点で回答済みと出す
  renameSync(question, dest);
  // 見出しの時刻は手元の時刻とタイムゾーンの略称（JST など）で書くため date に書かせる。Intl.DateTimeFormat の略称は libc と違う
  // （Asia/Tokyo で JST でなく GMT+9 になる）
  const at = execFileSync("date", ["+%Y-%m-%d %H:%M %Z"], { encoding: "utf8" }).replace(/\n+$/, "");
  appendFileSync(dest, `\n\n## ${heading}（${at}）\n\n${text}\n`);
  console.log(`質問を回答済みにしました → ${dest}`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`close-question: ${(e as Error).message}`);
  process.exit(1);
}
