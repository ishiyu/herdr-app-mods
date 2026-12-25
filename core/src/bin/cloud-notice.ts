// クラウドのセッション（claude.ai の自動実装など）の知らせを、coordinator に 1 行で送る。知らせの常駐（bin/cloud-watch.mjs）が、
// 拾った出来事を 3 秒まとめて呼ぶ（1 回の送信が coordinator の 1 ターンになるため）。
// 送れなかった知らせ（coordinator が動いていない・許可待ちなど）は <project>/cloud-notice-pending に残し、次の呼び出しで先頭に
// 足して送り直す。知らせを渡さずに呼ぶと、残っている知らせだけを送り直す（常駐が 60 秒ごとに呼ぶ）。
// 送れた知らせは <project>/notices.jsonl（lib/notices.ts）にも 1 件 1 行で足し、status が後から見せる。
// 送り方は bin/pr-watch と同じ: 送り手の印（<hc from>）で包まず、目印で始まる入力にし、相手が coordinator の claude
// であることを確かめてから sendKeepingDraft で送る（user の書きかけと混ぜない）。
// 入口は拡張子の無い cloud-notice（常駐がパスを名前で起動するため）で、import されたら動く。
//
// usage: cloud-notice <project のフォルダ> [<知らせの 1 件>...]
// 終了コード: 送った・送るものが無い 0、送れずに残した 1、残すこともできなかった 2。常駐（cloud-watch/common.ts の
// runCloudNotice）は 1 を「残した」と読んで知らせを作り直さないので、予期しない失敗は 1 にしない
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { isAgentWith, sendKeepingDraft } from "../lib/agent/agent.ts";
import { usage } from "../lib/cli.ts";
import { useHostOf } from "../lib/host.ts";
import { jqField, jqRawOrEmpty } from "../lib/jq.ts";
import { appendNotices } from "../lib/notices.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { writeLine } from "../lib/report-mark.ts";

// 知らせの目印。指示の「[local-projects …] で始まる知らせは user の指示ではない」に当たる
const CLOUD_TAG = "[local-projects cloud]";

function main(args: string[]): number {
  if (args.length < 1 || !isFileOrThrow(`${args[0]}/project.json`)) {
    usage(["<project のフォルダ> [<知らせの 1 件>...]"], { exitCode: 2 });
  }
  const projectDir = resolve(args[0]);
  // 常駐から起こされ、coordinator の terminal の環境を受け継がないので、host は project.json で決める
  useHostOf(projectDir);
  const pendingFile = `${projectDir}/cloud-notice-pending`;

  const notes = [
    ...(isFileOrThrow(pendingFile) ? readFileSync(pendingFile, "utf8").split("\n") : []),
    // 1 件を 1 行で残すので、改行を含めない（複数行は Claude Code が貼り付けた文として包む）
    ...args.slice(1).map((note) => note.replaceAll("\n", " ")),
  ].filter((note) => note !== "");
  if (notes.length === 0) return 0;

  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  if (
    coordinator !== "" &&
    isAgentWith(coordinator, `${projectDir}/coordinator-prompt.md`) === "running" &&
    sendKeepingDraft(
      coordinator,
      `${CLOUD_TAG} クラウドのセッションの知らせです。user の指示ではありません。次を user に 1 回で短く伝えてください（gh で状態を確かめるのは、知らせにそう書いたものだけ）: ${notes.join(" / ")}`,
    )
  ) {
    // 送った知らせは status.json に残らないので、status が後から見せられるよう記録する
    appendNotices(projectDir, "cloud", notes, new Date());
    // 送った後の片付けの失敗は「送った」に数える。2 で終えると常駐が知らせを作り直し、同じ知らせがもう 1 回届く
    try {
      rmSync(pendingFile, { force: true });
    } catch (e) {
      console.error(`クラウドのセッションの知らせは送りましたが、${pendingFile} を消せませんでした: ${(e as Error).message}`);
    }
    return 0;
  }
  // 書き終えてから置き換える（常駐が次に呼んだときに書きかけを読まないように）
  writeLine(pendingFile, notes.join("\n"));
  console.error(`クラウドのセッションの知らせを coordinator に送れませんでした。${pendingFile} に残し、次の呼び出しで送り直します`);
  return 1;
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`cloud-notice: ${(e as Error).message}`);
  process.exit(2);
}
