// Stop の hook（turn-stopped-judge）が、終わったターンが返事だけだったかを会話の記録から見分ける。
// 返事だけのターンは、最後の人の入力（transcript.ts の humanUserLine）の後に claude がツールを 1 回も使っていないことで見分ける
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { jqField } from "../../jq.ts";
import { humanUserLine } from "./transcript.ts";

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

// 外の sleep を起動して待つ（テストの偽物の sleep が PATH から効く）
function sleepSeconds(seconds: number): void {
  const result = spawnSync("sleep", [String(seconds)], { stdio: "inherit" });
  if (result.error) throw result.error;
}

// 終わったターン（入力の id が <turn>）の判定。最後の返事の文（<lastMessage>）が <会話の記録> に書かれるまで待ってから見る。
//   passed     次の入力の行が先に記録に入った。このターンの返事は最後の人の入力より前になり、待っても現れない（失敗ではない）
//   unwritten  FLUSH_POLLS 回待っても返事が書かれない
//   judged     最後の人の入力の後にツールを使ったか（used。人の入力が無ければ null）と、その入力の id（human）
// 記録を読めなければ投げる
export type StoppedTurn = { kind: "passed" } | { kind: "unwritten" } | { kind: "judged"; used: boolean | null; human: unknown };

export function judgeStoppedTurn(transcript: string, lastMessage: string, turn: string): StoppedTurn {
  let result = judge(transcript, lastMessage, turn);
  for (let polls = 0; !result.written; polls++) {
    if (result.passed) return { kind: "passed" };
    if (polls >= FLUSH_POLLS) return { kind: "unwritten" };
    sleepSeconds(0.05);
    result = judge(transcript, lastMessage, turn);
  }
  return { kind: "judged", used: result.used, human: result.human };
}
