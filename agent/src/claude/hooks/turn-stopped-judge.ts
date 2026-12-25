// thread の claude の Stop の hook（同じフォルダの turn-stopped）の判定。hook の入力を読み、中核の「ターンが終わった」
// （core/src/lib/turn-events.ts の turnStopped）に、返事だけのターンだったかを会話の記録から決める関数を渡す。いつ付け直すかは turnStopped。
//
// 返事だけのターンかの判定（人の入力の見分け、返事が記録に書かれるまでの待ち）は turn-judge.ts の judgeStoppedTurn。
// 延ばす入力を人の入力に数えると、続きの作業で印が消えたままの done の thread が、延ばす入力に「.」だけを返したターンで done に戻る。
// 入力（会話の記録のパス・ターンの最後の返事の文・ターンの入力の id）の読み方は hook-input.ts の readTurnStoppedInput。
// hook の本体（turn-stopped）が入力を受けてすぐ終え、後ろのプロセスでこれを動かす。失敗（0 でない終了と stderr）は hook の本体が
// thread のフォルダの turn-stopped.log に残す
import { isFileOrThrow, jqRaw, turnStopped, type TurnJudgement } from "../../../../core/src/lib/agent-api.ts";
import { MISSING_TRANSCRIPT, readTurnStoppedInput } from "../hook-input.ts";
import { judgeStoppedTurn } from "../turn-judge.ts";

function main(): number {
  const { dir, transcript, lastMessage, promptId } = readTurnStoppedInput();
  const judge = (): TurnJudgement => {
    // 返事の文の無いターン（取り消した・ツールだけで終えた）は、返事だけのターンと言えない
    if (lastMessage === "") return { kind: "not-reply-only" };
    if (transcript === "" || !isFileOrThrow(transcript)) {
      return { kind: "failed", reason: `会話の記録（${transcript || MISSING_TRANSCRIPT}）を読めないので、done の報告の印を付け直していません` };
    }
    const result = judgeStoppedTurn(transcript, lastMessage, promptId);
    // 次の入力が先に記録に入ったのは失敗ではない。付け直すかは次のターンの hook が決める
    if (result.kind === "passed") return { kind: "not-reply-only" };
    if (result.kind === "unwritten") {
      return { kind: "failed", reason: `最後の返事が会話の記録（${transcript}）に書かれないので、done の報告の印を付け直していません` };
    }
    if (result.used !== false) return { kind: "not-reply-only" };
    return { kind: "reply-only", inputId: result.human === null ? "" : jqRaw(result.human) };
  };
  return turnStopped({ dir, judge });
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`turn-stopped-judge: ${(e as Error).message}`);
  process.exit(1);
}
