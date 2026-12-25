// 報告の印と、入力の hook が残すファイルの読み書き。appendKeptLine は、Claude Code の Stop の hook の入口
// （agent/src/claude/hooks/turn-stopped）の append_kept_line と同じ書き方で、変えるときは両方を直す
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { localStampWithOffset } from "./clock.ts";
import { hostName, hostShowReport } from "./host.ts";
import { isFileOrThrow } from "./project-config.ts";

// 報告の印: thread の最後の報告の後に、続きの依頼を受けていないことを表す、thread のフォルダのファイル。
// 中身は「<status> <報告の時刻（status.json の at）>」の 1 行。report が置き、入力を受けると prompt-submitted が消し、done の後の
// 入力に返事だけで答えたターンの終わりに turn-stopped が置き直す。status.json は入力を受けても残るので、代わりにならない。
// 一覧（state.js の groupOf）・cleanup・start（concurrent-threads.ts）が読む。名前は state.js の currentReportOf の読み手とそろえる
export const CURRENT_REPORT_FILE = "report-current";
// thread が最後に受けた入力の id を書くファイル（prompt-submitted が書く）。turn-stopped が、判定の間に次の入力が来たかを見る。
// cleanup は、これがあれば入力で印が消える版の hook が動いた thread とみて、terminal が無くても印で続きの依頼を見分ける
export const INPUT_ID_FILE = "input-id";
// thread が最後に受けた入力の時点の会話の記録の大きさ（バイト数）を書くファイル（prompt-submitted が書く）。report が、その入力が
// 会話の記録に渡ったかを見る（agent/src/claude/transcript.ts の humanInputAfter）。作業中に送った入力は、hook が送った時点で動き、記録には実行中の
// ツールの結果の後ろに queued_command の attachment として渡る（Claude Code 2.1.355 で実測）。渡る前に報告すると、印が
// 続きの入力より後に付く。入力は届いた順に渡るので、最後の入力の分だけを持てば足りる
export const INPUT_SIZE_FILE = "input-transcript-size";

// ファイルの最初の行を、bash の read -r <名前> と同じく前後の空白とタブを除いて返す。無い・ファイルでなければ空
export function firstLineOf(path: string): string {
  if (!isFileOrThrow(path)) return "";
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    // 読む前に消された（入力を受けた・再開した）ら、無いのと同じ
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
  const newline = text.indexOf("\n");
  return (newline === -1 ? text : text.slice(0, newline)).replace(/^[ \t]+|[ \t]+$/g, "");
}

// 報告の印の中身。無ければ空
export function currentReportOf(dir: string): string {
  return firstLineOf(`${dir}/${CURRENT_REPORT_FILE}`);
}

// 1 行をファイルに書く。読み手（一覧の mod・report など）が空や書きかけを読まないよう、書き終えてから置き換える。
// 同時に書く相手と一時ファイルを分ける。書けなかったら、元のファイルを残し、一時ファイルを消してから投げ直す
export function writeLine(path: string, line: string): void {
  const tmp = `${path}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, `${line}\n`);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// thread のフォルダに、claude にも thread にも見せない出来事を 1 件 1 行（時刻・終了コード・理由のタブ区切り）で足す。
// 直近の <残す件数> 件だけを持つ。理由の改行とタブは 1 行に収めるため空白にする
export function appendKeptLine(path: string, kept: number, code: number, reason: string): void {
  // tail -n <残す件数 - 1> と同じく、最後の行に改行が無ければ、その行も 1 行に数えて改行なしで残す
  let previous = "";
  if (existsSync(path)) {
    const lines = readFileSync(path, "utf8").split("\n");
    const terminated = lines[lines.length - 1] === "";
    if (terminated) lines.pop();
    const tail = kept > 1 ? lines.slice(-(kept - 1)) : [];
    previous = tail.join("\n") + (tail.length > 0 && terminated ? "\n" : "");
  }
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, `${previous}${localStampWithOffset(new Date())}\t${code}\t${reason.replace(/[\n\t]/g, " ")}\n`);
  renameSync(tmp, path);
}

export function setCurrentReport(dir: string, status: string, at: string): void {
  writeLine(`${dir}/${CURRENT_REPORT_FILE}`, `${status} ${at}`);
}

export function clearCurrentReport(dir: string): void {
  rmSync(`${dir}/${CURRENT_REPORT_FILE}`, { force: true });
}

// 印を変えた後に、terminal の写しのラベルをそろえる（status と時刻を省くと消す）。写しなので、変えられなくても、何が変わるかを
// stderr に出して先へ進む（失敗の理由は hc が先に stderr に出す）。止めると、report は記録だけして coordinator に送らずに終わる
export function showReportOrWarn(terminal: string, status?: string, at?: string): void {
  if (!hostShowReport(terminal, status, at).ok) {
    console.error(
      `terminal ${terminal} の報告のラベルを変えられませんでした（上の ${hostName()} の出力が理由です）。報告の印（${CURRENT_REPORT_FILE}）は変えてあるので、一覧の見出しと cleanup の判定は正しいままです。sidebar（my-agents）の子の行だけが、次の報告か入力まで、変える前の印（要対応かどうか）のままになります。対応は要りません`,
    );
  }
}

// 報告の印と terminal の写しのラベルを置く手順。印を置いてはいけない入力（続きの依頼）が来ていれば置かず、置いてから来たら消す。
// 入力の hook（inputReceived。lib/turn-events.ts）は、入力の id と大きさを書いてから印とラベルを消すので、確かめてから置くまでの間に動いた hook は
// 置いた後に確かめれば分かり、それより後に動いた hook は自分で消す。report（入力の大きさで見る）と turnStopped
// （入力の id で見る）が使う。
//   input-before  置く前に入力が来ていたので、何も置いていない
//   removed       置いた後に入力が来ていたので、印を消した（ラベルは付けていない）
//   kept          印を置いた。ラベルを付けた後に入力が来ていたら、ラベルだけを消した（印は hook が消す）
export type MarkOutcome = "input-before" | "removed" | "kept";
export function markUnlessInput(steps: {
  inputArrived: () => boolean;
  place: () => void;
  unplace: () => void;
  label: () => void;
  unlabel: () => void;
}): MarkOutcome {
  if (steps.inputArrived()) return "input-before";
  steps.place();
  if (steps.inputArrived()) {
    steps.unplace();
    return "removed";
  }
  steps.label();
  if (steps.inputArrived()) steps.unlabel();
  return "kept";
}
