// 回送を受けた coordinator が、送り元の coordinator に「受け取った」と知らせる。照合（送り元の project.json の
// coordinator.terminal が <hc from> と同じか）が通った回送について、thread を起動する前に呼ぶ。
// 知らせるのは受け取ったことまでで、作業の結果は返さない。送り元の coordinator の claude が動いていなければ送らずに失敗する
// （待ち行列は持たない。relay と同じ）。
// 入口は拡張子の無い relay-received（open が書く許可の規則 Bash(<bin>/relay-received *) がパスを名前で指すため）で、
// import されたら動く。
//
// usage: relay-received <自分の project のフォルダ> <送り元の project のフォルダ> <回送 id> <何の依頼として受け取り、どう進めるかを 1 行で>
import { resolve } from "node:path";
import { isAgentWith, sendKeepingDraft } from "../lib/agent/agent.ts";
import { reject, usage } from "../lib/cli.ts";
import { hostSelf } from "../lib/host.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { isFileOrThrow, readProjectConfig, type ProjectConfig } from "../lib/project-config.ts";
import { signedBy } from "../lib/sender-mark.ts";
import { isBlank } from "../lib/text.ts";

// jq -er '.name' と同じく、無い・null・false なら失敗する
function projectName(config: ProjectConfig, path: string): string {
  const name = jqField(config, "name");
  if (name === null || name === false) throw new Error(`${path} に name がありません`);
  return jqRaw(name);
}

function coordinatorOf(config: ProjectConfig): string {
  return jqRawOrEmpty(jqField(config.coordinator, "terminal"));
}

function main(args: string[]): number {
  if (args.length !== 4 || !isFileOrThrow(`${args[0]}/project.json`)) {
    usage(["<自分の project のフォルダ> <送り元の project のフォルダ> <回送 id> <何の依頼として受け取り、どう進めるかを 1 行で>"]);
  }
  const ownDir = resolve(args[0]);
  if (!isFileOrThrow(`${args[1]}/project.json`)) reject(`送り元の project がありません（${args[1]}/project.json が無い）`);
  const sourceDir = resolve(args[1]);
  if (ownDir === sourceDir) reject("送り元が自分の project です");
  const [, , relayId, text] = args;
  // relay が付ける id（UTC の時刻）。回送の本文の 2 行目の「回送 id: 」の後ろをそのまま渡す
  if (!/^[0-9]{8}T[0-9]{6}Z$/.test(relayId)) {
    reject(`回送 id の形が違います: ${relayId}（回送の 2 行目の「回送 id: 」の後ろ。例 20261113T053012Z）`);
  }
  if (isBlank(text)) reject("どう進めるかの 1 行が空です");
  if (text.includes("\n")) reject("どう進めるかは 1 行で書いてください（改行があります）");

  // 送り元は <hc from="..."> の terminal が自分の送った先の coordinator かを確かめて知らせを信用する。
  // coordinator 以外（thread など）から送ると、その確かめに通らない文面になるので、ここで止める。
  // 同じ理由で、本文を自分の terminal の送り手の印で包んで送る
  const self = hostSelf();
  if (self === null) return 1;
  const ownConfig = readProjectConfig(`${ownDir}/project.json`);
  if (coordinatorOf(ownConfig) !== self) reject(`この terminal (${self}) は自分の project の coordinator ではありません`);
  const ownName = projectName(ownConfig, `${ownDir}/project.json`);
  const sourceConfig = readProjectConfig(`${sourceDir}/project.json`);
  const sourceName = projectName(sourceConfig, `${sourceDir}/project.json`);
  const target = coordinatorOf(sourceConfig);

  // hc send は相手がシェルだと本文をコマンドとして実行させてしまう。terminal が無い・別のプログラムのときも送らない
  if (target === "" || isAgentWith(target, `${sourceDir}/coordinator-prompt.md`) !== "running") {
    reject(
      `送り元の project (${sourceName}) の coordinator が動いていないので、受け取った知らせを送りません（terminal: ${target || "記録なし"}）。知らせは送り元に届きません`,
    );
  }

  // 目印は回送（[project <名前> relay]）と見分けるため、先頭に固定の形で置く。受け取ったことは目印が表すので、
  // 2 行目は id と受け手の 1 行だけにする（1 行は「〜として受け取り、〜」と書かれ、定型の文を足すと重なる）
  const line = `[project ${ownName} relay-received] 受け手: ${ownDir}\n回送 ${relayId}: ${text}`;
  if (!sendKeepingDraft(target, signedBy(self, line))) reject(`送れませんでした（project ${sourceName} の coordinator (${target})）`);
  console.log(`送信 → project ${sourceName} の coordinator (${target})`);
  return 0;
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`relay-received: ${(e as Error).message}`);
  process.exit(1);
}
