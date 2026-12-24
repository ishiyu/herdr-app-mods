// 何を扱う project かを 1 行で project.json の description に書く・外す。coordinator が user に頼まれて呼ぶ。
// projects がほかの project の coordinator に出し、回送の送り先を考える手がかりになる。
// 入口は拡張子の無い describe（open が書く許可の規則 Bash(<bin>/describe *) がパスを名前で指すため）で、import されたら動く。
//
// usage: describe <project のフォルダ> <何を扱う project かを 1 行で>
//        describe <project のフォルダ> --clear
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { writeJsonFile } from "../lib/json-file.ts";
import { isBlank } from "../lib/text.ts";

type ProjectConfig = Record<string, unknown>;

function usage(): never {
  // 前の bash の版の $0 と同じく、呼ばれた入口のパスを出す
  const self = process.argv[1];
  console.error(`usage: ${self} <project のフォルダ> <何を扱う project かを 1 行で>`);
  console.error(`       ${self} <project のフォルダ> --clear`);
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

function readConfig(path: string): ProjectConfig {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} が JSON のオブジェクトではありません`);
  }
  return value as ProjectConfig;
}

function main(args: string[]): void {
  if (args.length !== 2 || !isFile(`${args[0]}/project.json`)) usage();
  const [dir, text] = args;
  const path = resolve(dir, "project.json");

  if (text === "--clear") {
    const config = readConfig(path);
    delete config.description;
    writeJsonFile(path, config);
    console.log("説明を外しました");
    return;
  }

  if (isBlank(text)) reject("説明が空です");
  // 一覧では 1 project の 1 行に出すので、改行を受け付けない
  if (text.includes("\n")) reject("説明は 1 行で書いてください（改行があります）");

  const config = readConfig(path);
  config.description = text;
  writeJsonFile(path, config);
  console.log(`説明: ${text}`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`describe: ${(e as Error).message}`);
  process.exit(1);
}
