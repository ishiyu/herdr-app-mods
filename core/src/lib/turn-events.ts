// thread の agent から届く 2 つの出来事（入力が届いた・ターンが終わった）で、報告の印（report-current）と入力のファイルを
// どう変えるか。agent によらない部分だけを持ち、agent の hook の入口（Claude Code なら agent/src/claude/hooks/）が、hook の入力を
// 読んで人の入力かを見分けてから、lib/agent-api.ts を通して呼ぶ。中核に hook の入力を受ける入口を置かないため。
// lib/agent/agent.ts は import しない（agent の実装が lib/agent-api.ts を通してこのファイルを読むので、循環する）
import { readFileSync, rmSync } from "node:fs";
import { hostSelf, hostShowReport, type HostDone } from "./host.ts";
import { jqRaw } from "./jq.ts";
import { isFileOrThrow } from "./project-config.ts";
import { clearCurrentReport, currentReportOf, INPUT_ID_FILE, INPUT_SIZE_FILE, markUnlessInput, writeLine } from "./report-mark.ts";
import { doneRemarkSteps } from "./report-mark-steps.ts";

// 入力が届いた。入力を受けた時点で前の報告は済んだことになるので、報告の印を消す。消さないと、user が thread の画面に直接答えて、
// thread が報告せずにターンを終えたとき、一覧が前の報告の見出しと要約を出したままになり、cleanup も done の後の続きの依頼に
// 気づかない。人や coordinator からの続きの依頼でない入力（agent が裏で動かした作業の終わりの知らせ・subagent の結果の受け渡し・
// 見張りが prompt cache を延ばす入力）では、入口が呼ばない。
//
// 消す前に、入力の id（inputId）を input-id に書く。前のターンの判定を後ろのプロセスで行う turnStopped が、次の入力が来ていることを
// 見分け、作業中の thread に done を付けない。順番を逆にすると、消した後・書く前に turnStopped が印を置き直し、入力に気づかないまま残す。
//
// 同じく消す前に、agent が後で比べる会話の位置（position）を input-transcript-size に書く。report が、この入力が会話に渡る前に
// 報告しているか（作業中に送られた入力が順番待ちのまま、前の依頼の報告をしているか）を見分け、印を置かない。消した後に書くと、
// 間に動いた report が古い位置で見て印を置き、続きの入力に気づかないまま残す。position が null（測れない）なら、前の入力の位置を
// 残さない（report は位置が無ければ、入力が会話に渡っているとみなして印を置く）。
//
// id と位置を書けなくても（ディスクの空きが無いなど）印とラベルは消し、最後に失敗（1）で終わる。ここで止めると、続きの作業を
// 終えた thread が報告済みに見え、cleanup の消せる側に入る。host の terminal の写しのラベルを外せなければ、host の終了コードを返す
export function inputReceived(o: { dir: string; inputId: string; position: number | null }): number {
  let written = true;
  try {
    writeLine(`${o.dir}/${INPUT_ID_FILE}`, o.inputId);
  } catch (e) {
    console.error(`prompt-submitted: ${(e as Error).message}`);
    written = false;
  }
  const sizeFile = `${o.dir}/${INPUT_SIZE_FILE}`;
  if (o.position === null) {
    rmSync(sizeFile, { force: true });
  } else {
    try {
      writeLine(sizeFile, String(o.position));
    } catch (e) {
      console.error(`prompt-submitted: ${(e as Error).message}`);
      rmSync(sizeFile, { force: true });
      written = false;
    }
  }
  clearCurrentReport(o.dir);
  const self = hostSelf();
  if (self === null) return 1;
  const shown = hostShowReport(self);
  if (!shown.ok) return shown.code;
  return written ? 0 : 1;
}

// 終わったターンが返事だけだったかの、agent の判定
//   reply-only      最後の人の入力（id が inputId。人の入力が無ければ空）の後に、agent がツールを 1 回も使わずに返事だけで終えた
//   not-reply-only  返事だけのターンと言えない（返事の文が無い・ツールを使った・次の入力が先に会話に入った・人の入力が無い）
//   failed          判定できなかった。reason は thread のフォルダの turn-stopped.log に残す理由
export type TurnJudgement = { kind: "reply-only"; inputId: string } | { kind: "not-reply-only" } | { kind: "failed"; reason: string };

// ターンが終わった。done を報告した thread に人の入力が来て（inputReceived が報告の印を消した）、thread が報告せずに返事だけで
// ターンを終えたら、前の done の報告の印を付け直す。付け直さないと、「coordinator に伝えた？」のような確認の質問に答えただけの
// thread が、一覧で未報告（待ち）に出て、cleanup でも「done の後に追加の依頼」として残る（m-ai-player の t086）。
//
// 返事だけのターンは、最後の人の入力の後に agent がツールを 1 回も使っていないことで見分ける（user の決定、2026-12-05）。
// 続きの作業ならツールを使うので、付け直さずに印を消したままにする（報告の古い見出しで作業を隠さない）。
// ツールで調べてから答えた確認の質問は消したままになる（安全側に外れる）。ツールを使わずに文だけで返した続きの依頼は done に
// 戻る（選んだ案の受け入れた損）。
// 付け直すのは done だけ。needs-you・blocked・waiting に付け直すと、user が答えた後に thread が文だけで聞き返したとき、
// 古い質問の要約を出し直す。
//
// judge（agent が会話から判定する。待つことがある）は、付け直しうるターンだとわかってから呼ぶ。投げたらそのまま投げる（入口が拾う）。
// 判定できなければ理由を stderr に出して 1 を返す
export function turnStopped(o: { dir: string; judge: () => TurnJudgement }): number {
  // 報告したターンか、印を消す入力の無かったターン
  if (currentReportOf(o.dir) !== "") return 0;
  // 報告がまだ無ければ付け直すものも無い
  const statusPath = `${o.dir}/status.json`;
  if (!isFileOrThrow(statusPath)) return 0;
  if (readStatusJson(statusPath).status !== "done") return 0;
  const judged = o.judge();
  if (judged.kind === "not-reply-only") return 0;
  if (judged.kind === "failed") {
    console.error(judged.reason);
    return 1;
  }
  const at = jqRaw(readStatusJson(statusPath).at);
  const self = hostSelf();
  if (self === null) return 1;
  markUnlessInput(
    doneRemarkSteps(
      o.dir,
      at,
      judged.inputId,
      () => orExit(hostShowReport(self, "done", at)),
      () => orExit(hostShowReport(self)),
    ),
  );
  return 0;
}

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

// terminal の写しのラベルを変えられなければ、host の終了コードで終える（理由は host が stderr に出す）
function orExit(result: HostDone): void {
  if (!result.ok) process.exit(result.code);
}
