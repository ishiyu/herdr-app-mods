// report と turnStopped（lib/turn-events.ts）が報告の印を置く手順（lib/report-mark.ts の markUnlessInput）に渡す配線。印を置いた後に入力が来て
// 消す経路は、bun の中の rename の途中に tests/run.sh から割り込めないので、配線をここに出して tests/report-mark-steps.test.ts で確かめる
import { appendKeptLine, clearCurrentReport, firstLineOf, INPUT_ID_FILE, markUnlessInput, setCurrentReport } from "./report-mark.ts";

// 印を置かなかった報告を残すファイル。前提（入力の hook は、その入力が会話の記録に書かれる前に動く）が Claude Code の版で崩れると、
// すべての報告で印が付かなくなるので、気づけるよう thread のフォルダに残す。thread には出さない（出すと thread が報告を打ち直す）
export const UNMARKED_LOG = "report-unmarked.log";
export const UNMARKED_KEPT = 50;

// report の報告の印と terminal の写しのラベルを置く。最後の入力がまだ会話の記録に渡っていなければ置かない。
// 戻り値: 印を置かなかった（report-unmarked.log に残した）なら true
export function markReportUnlessInput(steps: {
  dir: string; // thread のフォルダ
  status: string;
  at: string;
  inputArrived: () => boolean;
  seen: () => string; // report-unmarked.log の理由の括弧の中に書く、見た値（呼ぶ時点の値を使う）
  label: () => void;
  unlabel: () => void;
}): boolean {
  const { dir, status, at } = steps;
  const skipMark = (when: string): void => {
    try {
      appendKeptLine(
        `${dir}/${UNMARKED_LOG}`,
        UNMARKED_KEPT,
        1,
        `${status} の報告の印を${when}に見て置かなかった: 最後の入力の時点の大きさより後ろに人の入力が無い（${steps.seen()}）`,
      );
    } catch {
      // 残せなくても報告は coordinator に届ける。残せなかったことを出すと、thread が報告を打ち直す
    }
  };
  const outcome = markUnlessInput({
    inputArrived: steps.inputArrived,
    place: () => setCurrentReport(dir, status, at),
    unplace: () => clearCurrentReport(dir),
    label: steps.label,
    unlabel: steps.unlabel,
  });
  if (outcome === "input-before") skipMark("置く前");
  else if (outcome === "removed") skipMark("置いた後");
  return outcome !== "kept";
}

// done の報告の印を付け直す手順。入力が来たかは input-id が最後の人の入力の id（human、無ければ空）と違うかで見る
export function doneRemarkSteps(
  dir: string,
  at: string,
  human: string,
  label: () => void,
  unlabel: () => void,
): Parameters<typeof markUnlessInput>[0] {
  return {
    // 記録にある最後の人の入力のほかに、報告の印を消した入力があるか。prompt-submitted は、印を消す前に入力の id を input-id に書く。
    // 記録の id と違えば、次の入力が来ていて、その行がまだ記録に無い。
    // 時刻では比べない。順番待ちの入力では、UserPromptSubmit の hook は前のターンの途中で動き、次のターンの始まりには動かない
    // （2.1.354 で実測）ので、ターンの終わりより前の時刻になる
    inputArrived: () => {
      const id = firstLineOf(`${dir}/${INPUT_ID_FILE}`);
      return id !== "" && id !== human;
    },
    place: () => setCurrentReport(dir, "done", at),
    unplace: () => clearCurrentReport(dir),
    label,
    unlabel,
  };
}
