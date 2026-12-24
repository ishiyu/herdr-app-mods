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
// 人の入力は、記録の本体の user の行のうち lib/transcript.ts の humanUserLine に当たるもの。延ばす入力を人の入力に数えると、
// 続きの作業で印が消えたままの done の thread が、延ばす入力に「.」だけを返したターンで done に戻る。
// 入力は claude が stdin に渡す JSON（transcript_path に会話の記録のパス、last_assistant_message にターンの最後の返事の文、
// prompt_id にターンの入力の id。Claude Code 2.1.337 で実測）。
// hook の本体（bin/turn-stopped）が入力を受けてすぐ終え、後ろのプロセスでこれを動かす。失敗（0 でない終了と stderr）は hook の本体が
// thread のフォルダの turn-stopped.log に残す
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostSelf, hostShowReport, type HostDone } from "../lib/host.ts";
import { claudeProjectDir, hookField, readHookInput } from "../lib/hook-input.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import {
  clearCurrentReport,
  currentReportOf,
  firstLineOf,
  INPUT_ID_FILE,
  markUnlessInput,
  setCurrentReport,
} from "../lib/report-mark.ts";
import { jqField, jqRaw } from "../lib/jq.ts";
import { humanUserLine } from "../lib/transcript.ts";

// hook が動いた時点では、そのターンの行（ツールの行から最後の返事まで）がまだ記録に書かれていないことが多い。書かれる前に
// 読むと、ツールを使ったターンを返事だけと誤るので、最後の返事の文が記録に入るまで、0.05 秒おきにこの回数まで待つ。
// 書かれる時期はアカウントで違い、個人のアカウントでは hook の開始から約 0.1 秒以内、チームのアカウントでは Stop の hook が
// 全部（user の設定の hook も含む）終わってから約 0.12 秒後（2.1.354 で実測）。1 回ごとに記録を読む時間が足されるので、
// 上限は 5 秒ではなく 8〜10 秒ほどになる
const FLUSH_POLLS = 100;

// 最後の人の入力から後について、ツールを使ったか（used。人の入力が見つからなければ null で、付け直さない）と、最後の返事の文が
// 記録に入ったか（written）。返事が複数の text の塊に分かれていても、last_assistant_message は最後の塊で終わる。
// human は最後の人の入力の id。passed は、判定しているターンの入力（turn）より後に別の人の入力の行があるか
type Judged = { used: boolean | null; human: unknown; passed: boolean; written: boolean };

function judge(transcript: string, lastMessage: string, turn: string): Judged {
  let used: boolean | null = null;
  let text: unknown = null;
  let human: unknown = null;
  let started = false;
  let passed = false;
  for (const raw of readFileSync(transcript, "utf8").split("\n")) {
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(raw);
    } catch {
      // 書きかけの行（と空の行）は飛ばす。書き終わった後の読み直しで数える
      continue;
    }
    if (typeof line !== "object" || line === null || Array.isArray(line) || line.isSidechain === true) continue;
    if (line.promptId === turn) started = true;
    if (humanUserLine(line)) {
      used = false;
      text = null;
      human = line.promptId ?? null;
      passed = passed || (started && line.promptId !== turn);
    } else if (line.type === "assistant") {
      const blocks = contentBlocks(line);
      if (used !== null && blocks.some((block) => jqField(block, "type") === "tool_use")) used = true;
      const texts = blocks.filter((block) => jqField(block, "type") === "text").map((block) => jqField(block, "text"));
      if (texts.length > 0 && texts[texts.length - 1] !== null) text = texts[texts.length - 1];
    }
  }
  if (text !== null && typeof text !== "string") throw new Error(`返事の text が文字列ではありません: ${JSON.stringify(text).slice(0, 100)}`);
  return { used, human, passed, written: text !== null && lastMessage.endsWith(text) };
}

// jq の .message.content[]? と同じく、読めなければ塊は無いとみなす
function contentBlocks(line: Record<string, unknown>): unknown[] {
  try {
    const content = jqField(jqField(line, "message"), "content");
    if (Array.isArray(content)) return content;
    if (content !== null && typeof content === "object") return Object.values(content);
  } catch {
    // .message がオブジェクトでない行
  }
  return [];
}

// bash の版と同じく外の sleep を起動して待つ（テストの偽物の sleep が PATH から効く）
function sleepSeconds(seconds: number): void {
  const result = spawnSync("sleep", [String(seconds)], { stdio: "inherit" });
  if (result.error) throw result.error;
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

// terminal の写しのラベルを変えられなければ、hc の終了コードで終える（理由は hc が stderr に出す）
function orExit(result: HostDone): void {
  if (!result.ok) process.exit(result.code);
}

function main(): number {
  const dir = claudeProjectDir();
  const input = readHookInput();
  const transcript = hookField(input, "transcript_path");
  const lastMessage = hookField(input, "last_assistant_message");
  const promptId = hookField(input, "prompt_id");
  // 報告したターンか、印を消す入力の無かったターン
  if (currentReportOf(dir) !== "") return 0;
  // 報告がまだ無ければ付け直すものも無い
  const statusPath = `${dir}/status.json`;
  if (!isFileOrThrow(statusPath)) return 0;
  if (readStatusJson(statusPath).status !== "done") return 0;
  // 返事の文の無いターン（取り消した・ツールだけで終えた）は、返事だけのターンと言えないので付け直さない
  if (lastMessage === "") return 0;
  if (transcript === "" || !isFileOrThrow(transcript)) {
    console.error(`会話の記録（${transcript || "hook の入力に transcript_path が無い"}）を読めないので、done の報告の印を付け直していません`);
    return 1;
  }
  let result = judge(transcript, lastMessage, promptId);
  for (let polls = 0; !result.written; polls++) {
    // 次の入力の行が記録に入ると、このターンの返事は最後の人の入力より前になり、待っても現れない。失敗ではない。
    // 付け直すかは次のターンの hook が決める
    if (result.passed) return 0;
    if (polls >= FLUSH_POLLS) {
      console.error(`最後の返事が会話の記録（${transcript}）に書かれないので、done の報告の印を付け直していません`);
      return 1;
    }
    sleepSeconds(0.05);
    result = judge(transcript, lastMessage, promptId);
  }
  if (result.used !== false) return 0;
  const human = result.human === null ? "" : jqRaw(result.human);
  // 記録にある最後の人の入力のほかに、報告の印を消した入力があるか。prompt-submitted は、印を消す前に入力の id を input-id に書く。
  // 記録の id と違えば、次の入力が来ていて、その行がまだ記録に無い。
  // 時刻では比べない。順番待ちの入力では、UserPromptSubmit の hook は前のターンの途中で動き、次のターンの始まりには動かない
  // （2.1.354 で実測）ので、ターンの終わりより前の時刻になる
  const inputArrived = (): boolean => {
    const id = firstLineOf(`${dir}/${INPUT_ID_FILE}`);
    return id !== "" && id !== human;
  };
  const at = jqRaw(readStatusJson(statusPath).at);
  const self = hostSelf();
  if (self === null) return 1;
  markUnlessInput({
    inputArrived,
    place: () => setCurrentReport(dir, "done", at),
    unplace: () => clearCurrentReport(dir),
    label: () => orExit(hostShowReport(self, "done", at)),
    unlabel: () => orExit(hostShowReport(self)),
  });
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`turn-stopped-judge: ${(e as Error).message}`);
  process.exit(1);
}
