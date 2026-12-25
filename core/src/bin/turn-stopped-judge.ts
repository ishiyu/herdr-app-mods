// thread の claude の Stop の hook（bin/turn-stopped）の判定。done を報告した thread に人の入力が来て（UserPromptSubmit の hook の
// prompt-submitted が報告の印を消した）、thread が報告せずに返事だけでターンを終えたら、前の done の報告の印（report-current）を
// 付け直す。付け直さないと、「coordinator に伝えた？」のような確認の質問に答えただけの thread が、一覧で未報告（待ち）に出て、
// cleanup でも「done の後に追加の依頼」として残る（m-ai-player の t086）。
//
// 返事だけのターンは、最後の人の入力の後に claude がツールを 1 回も使っていないことで見分ける（user の決定、2026-12-05）。
// 続きの作業ならツールを使うので、付け直さずに印を消したままにする（報告の古い見出しで作業を隠さない）。
// ツールで調べてから答えた確認の質問は消したままになる（安全側に外れる）。ツールを使わずに文だけで返した続きの依頼は done に
// 戻る（選んだ案の受け入れた損）。
// 付け直すのは done だけ。needs-you・blocked・waiting に付け直すと、user が答えた後に thread が文だけで聞き返したとき、
// 古い質問の要約を出し直す。
//
// 返事だけのターンかの判定（人の入力の見分け、返事が記録に書かれるまでの待ち）は agent/claude-code/turn-judge.ts の judgeStoppedTurn。
// 延ばす入力を人の入力に数えると、続きの作業で印が消えたままの done の thread が、延ばす入力に「.」だけを返したターンで done に戻る。
// 入力（会話の記録のパス・ターンの最後の返事の文・ターンの入力の id）の読み方は agent/claude-code/hook-input.ts の readTurnStoppedInput。
// hook の本体（bin/turn-stopped）が入力を受けてすぐ終え、後ろのプロセスでこれを動かす。失敗（0 でない終了と stderr）は hook の本体が
// thread のフォルダの turn-stopped.log に残す
import { readFileSync } from "node:fs";
import { judgeStoppedTurn, MISSING_TRANSCRIPT, readTurnStoppedInput } from "../lib/agent/agent.ts";
import { hostSelf, hostShowReport, type HostDone } from "../lib/host.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import { currentReportOf, markUnlessInput } from "../lib/report-mark.ts";
import { doneRemarkSteps } from "../lib/report-mark-steps.ts";
import { jqRaw } from "../lib/jq.ts";

function readStatusJson(path: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    // 読めない status.json を「done でない」と同じに扱うと、付け直すべき印を黙って付けずに終わるので、失敗として残す
    throw new Error(`${path} を JSON として読めません: ${(e as Error).message}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} が JSON のオブジェクトではありません`);
  return value as Record<string, unknown>;
}

// terminal の写しのラベルを変えられなければ、hc の終了コードで終える（理由は hc が stderr に出す）
function orExit(result: HostDone): void {
  if (!result.ok) process.exit(result.code);
}

function main(): number {
  const { dir, transcript, lastMessage, promptId } = readTurnStoppedInput();
  // 報告したターンか、印を消す入力の無かったターン
  if (currentReportOf(dir) !== "") return 0;
  // 報告がまだ無ければ付け直すものも無い
  const statusPath = `${dir}/status.json`;
  if (!isFileOrThrow(statusPath)) return 0;
  if (readStatusJson(statusPath).status !== "done") return 0;
  // 返事の文の無いターン（取り消した・ツールだけで終えた）は、返事だけのターンと言えないので付け直さない
  if (lastMessage === "") return 0;
  if (transcript === "" || !isFileOrThrow(transcript)) {
    console.error(`会話の記録（${transcript || MISSING_TRANSCRIPT}）を読めないので、done の報告の印を付け直していません`);
    return 1;
  }
  const result = judgeStoppedTurn(transcript, lastMessage, promptId);
  // 次の入力が先に記録に入ったのは失敗ではない。付け直すかは次のターンの hook が決める
  if (result.kind === "passed") return 0;
  if (result.kind === "unwritten") {
    console.error(`最後の返事が会話の記録（${transcript}）に書かれないので、done の報告の印を付け直していません`);
    return 1;
  }
  if (result.used !== false) return 0;
  const human = result.human === null ? "" : jqRaw(result.human);
  const at = jqRaw(readStatusJson(statusPath).at);
  const self = hostSelf();
  if (self === null) return 1;
  markUnlessInput(doneRemarkSteps(dir, at, human, () => orExit(hostShowReport(self, "done", at)), () => orExit(hostShowReport(self))));
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`turn-stopped-judge: ${(e as Error).message}`);
  process.exit(1);
}
