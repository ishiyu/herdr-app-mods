// local projects が自分で止めた thread の印。thread のフォルダの stopping に、止めた terminal を 1 行で書く。
// 止める所（bin/cleanup の片付け・bin/message の引き継ぎと Chrome の再開）が止める直前に書き、見張りの監視の部品
// （monitor/src/parent-notes/）は、印の terminal と thread.json の terminal が同じ thread の終了を coordinator に知らせない。
// 印は terminal を持つので、message の再開で terminal が替わった thread は、新しい terminal の終了をまた知らせる（止められた thread の
// 印を消す処理は要らない）。止めるのに失敗したら clearStopping で消す（thread は動き続けるので、その許可待ちと終了をまた知らせる）。
// host によらず書く（親に自分で知らせる host では誰も読まないが、害は無い）
import { rmSync } from "node:fs";
import { firstLineOf, writeLine } from "./report-mark.ts";

const MARK = "stopping";

// 止める前に、止める terminal を印に書く。書けなければ理由を stderr に出して投げずに戻る（止めることを優先する。書けなかったときは、
// 見張りの終了の知らせが 1 回余分に届くだけ）
export function markStopping(dir: string, terminal: string): void {
  try {
    writeLine(`${dir}/${MARK}`, terminal);
  } catch (e) {
    console.error(`${dir}/${MARK} を書けませんでした（この thread の終了を見張りが coordinator に知らせることがあります）: ${(e as Error).message}`);
  }
}

// 印の terminal。印が無ければ空
export function stoppingTerminalOf(dir: string): string {
  return firstLineOf(`${dir}/${MARK}`);
}

// 止めるのに失敗したときに、markStopping で書いた印を消す。印が別の terminal なら残す（その terminal は前に止めたもの）。
// 消せなければ理由を stderr に出して投げずに戻る（止める側の失敗の扱いを優先する。消せないと、この thread の許可待ちと終了を
// 見張りが知らせない）
export function clearStopping(dir: string, terminal: string): void {
  if (stoppingTerminalOf(dir) !== terminal) return;
  try {
    rmSync(`${dir}/${MARK}`, { force: true });
  } catch (e) {
    console.error(`${dir}/${MARK} を消せませんでした（この thread の許可待ちと終了を見張りが coordinator に知らせません。消してください）: ${(e as Error).message}`);
  }
}
