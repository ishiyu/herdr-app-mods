// coordinator が自分で立てた問い（done の報告・見張りの知らせ・回送から立てたものと、どの thread にも属さないもの）を、
// 質問だけの行として一覧に出す。threads/<id>/ を thread と同じ番号の列で作り、thread.json（kind: "question"。claude は
// 動かさないので terminal も会話の id も無い）と question.md を置く。一覧は terminal の無い行のうち question.md のあるものを
// 要対応のあなた待ちに出すので、一覧の mod を変えずに読める。
// 元の thread のフォルダに書かないのは、message がその thread に何かを送るたび、report が done のたびに、その thread の
// question.md を回答済みにするため（元の thread が片付け済みでも書けない）。
// user の答えに沿って動いたら、coordinator が close-question で閉じる。閉じた行は cleanup が片付ける。
// 入口は拡張子の無い ask（open が書く許可の規則 Bash(<bin>/ask *) がパスを名前で指すため）で、import されたら動く。
//
// usage: ask <project のフォルダ> <題名> <質問のファイル>
// stdout (成功時): THREAD_ID=<id> の行と、置いた質問のパス
import { copyFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonFile } from "../lib/json-file.ts";
import { newThreadDir } from "../lib/new-thread-dir.ts";

function usage(): never {
  // 前の bash の版の $0 と同じく、呼ばれた入口のパスを出す
  console.error(`usage: ${process.argv[1]} <project のフォルダ> <題名> <質問のファイル>`);
  process.exit(1);
}

function reject(message: string): never {
  console.error(message);
  process.exit(1);
}

// 前の bash の版の [[ -f ]] と同じく、無い・途中がフォルダでないものはファイルでないとみなす
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

// 前の bash の版の [[ -s ]] と同じく、有って大きさが 0 でない
function isNonEmpty(path: string): boolean {
  try {
    return statSync(path).size > 0;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

function main(args: string[]): void {
  if (args.length !== 3 || !isFile(`${args[0]}/project.json`) || args[1] === "") usage();
  const [dir, title, questionFile] = args;
  const projectDir = resolve(dir);
  if (!isNonEmpty(questionFile)) reject(`質問のファイル ${questionFile} が無いか空です`);

  const id = newThreadDir(projectDir);
  if (id === null) process.exit(1);
  const threadDir = `${projectDir}/threads/${id}`;
  // UTC の秒まで（ミリ秒を付けない）。前の版の date -u +%Y-%m-%dT%H:%M:%SZ と同じ形
  const startedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  writeJsonFile(`${threadDir}/thread.json`, { id, title, kind: "question", startedAt });
  // question.md を最後に置く。一覧は thread.json の無いフォルダを飛ばし、question.md の書き込みを読み直しのきっかけにする
  copyFileSync(questionFile, `${threadDir}/question.md`);

  console.log(`THREAD_ID=${id}`);
  console.log(
    `質問だけの行 ${id} を作りました → ${threadDir}/question.md。user の答えに沿って動いたら close-question で閉じてください（message では送れません）`,
  );
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`ask: ${(e as Error).message}`);
  process.exit(1);
}
