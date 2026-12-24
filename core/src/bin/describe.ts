// 何を扱う project かを 1 行で project.json の description に書く・外す。coordinator が user に頼まれて呼ぶ。
// projects がほかの project の coordinator に出し、回送の送り先を考える手がかりになる。
// 入口は拡張子の無い describe（open が書く許可の規則 Bash(<bin>/describe *) がパスを名前で指すため）で、import されたら動く。
//
// usage: describe <project のフォルダ> <何を扱う project かを 1 行で>
//        describe <project のフォルダ> --clear
import { resolve } from "node:path";
import { reject, usage } from "../lib/cli.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { isBlank } from "../lib/text.ts";

const USAGE = ["<project のフォルダ> <何を扱う project かを 1 行で>", "<project のフォルダ> --clear"];

function main(args: string[]): void {
  if (args.length !== 2 || !isFileOrThrow(`${args[0]}/project.json`)) usage(USAGE);
  const [dir, text] = args;
  const path = resolve(dir, "project.json");

  if (text === "--clear") {
    const config = readProjectConfig(path);
    delete config.description;
    writeJsonFile(path, config);
    console.log("説明を外しました");
    return;
  }

  if (isBlank(text)) reject("説明が空です");
  // 一覧では 1 project の 1 行に出すので、改行を受け付けない
  if (text.includes("\n")) reject("説明は 1 行で書いてください（改行があります）");

  const config = readProjectConfig(path);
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
