// 一覧の質問の画面の回答欄が使う、herdr に依存しない部分。node のテストから読む。
// 型は JSDoc で書く（mod の QuickJS が読むので TS にしない）。次の行の指示で、core/tsconfig.json の include に入れた
// このファイルの中身も、tsc が型の通りかを確かめる
// @ts-check

/** @typedef {{ key: string, name: string }} Choice */
/**
 * 回答欄の送信の状態（一覧の mod の answerState と一覧の画面の Screen.answerState が持つ形）
 * @typedef {{ id: string, kind: "sending", text: "", question: string | null, value: string }
 *   | { id: string, kind: "sent", text: "", at: number, question: string | null }
 *   | { id: string, kind: "error", text: string, value?: string }} AnswerState
 */

// 送る 1 行の末尾に付ける印。coordinator の prompt（「user に判断を仰ぐ」）が、この形でも user の答えとして受ける
export const ANSWER_MARK = "（一覧の回答欄から）";

// question.md の選択肢（coordinator の prompt の雛形の「### A: <案の名前>」）を [{ key: "A", name: "<案の名前>" }] で返す。
// 同じ記号が 2 回出たら最初のものを使う。<!-- --> の中は読まない
/**
 * @param {unknown} text
 * @returns {Choice[]}
 */
export function choicesOf(text) {
  if (typeof text !== "string") return [];
  /** @type {Choice[]} */
  const choices = [];
  for (const line of text.replace(/<!--[\s\S]*?(-->|$)/g, "").split("\n")) {
    const m = /^###\s+([A-Z])\s*[:：]\s*(.*?)\s*#*\s*$/.exec(line.trim());
    if (m && !choices.some((c) => c.key === m[1])) choices.push({ key: m[1], name: m[2] });
  }
  return choices;
}

// 回答欄の先頭を選んだ記号にする。先頭に別の記号（「B」「B。」「B: 」など）があれば置き換え、補足は残す
/**
 * @param {string | null | undefined} value
 * @param {string} key
 * @returns {string}
 */
export function withChoice(value, key) {
  const rest = (value ?? "").replace(/^\s*[A-Z](?:\s*[。、.:：]|\s+|$)\s*/, "");
  return `${key}。${rest}`;
}

// 回答欄の送信の状態（{ id, kind, question, ... }）のうち、いまの thread に出してよいもの。無ければ null。
// 送れた状態（sent）は、送ったときの質問の文（question）がいまの question.md と同じあいだだけ出す。coordinator は次の問いを
// 同じパスの question.md に書き直す（thread の次の報告、1 つの報告の問いを 1 問ずつ出すとき）ので、id だけで見ると、
// まだ答えていない次の問いにも「回答を送信済み」が出る
/**
 * @param {AnswerState | null | undefined} state
 * @param {{ id: string, question?: string | null } | null | undefined} thread
 * @returns {AnswerState | null}
 */
export function answerStateFor(state, thread) {
  if (!state || !thread || state.id !== thread.id) return null;
  if (state.kind === "sent" && state.question !== thread.question) return null;
  return state;
}

// その thread の答えを送信中か。送信中は、送る 1 行にした文と入力欄の文が食い違わないよう、入力欄を描かずに送った文を読み取り専用で
// 出し、選択肢のボタン・「送る」・⌘Enter も受けない。入力欄（gpui-base の TextareaState）には、mod から非活性・読み取り専用にする
// API が無い（herdr-app v0.1.18 の gpui-kit.d.ts と shell の entity_api.rs）ため、描かないことで打鍵を受けないようにする
/**
 * @param {AnswerState | null | undefined} state
 * @param {string} id
 * @returns {boolean}
 */
export function isSendingFor(state, id) {
  return !!state && state.id === id && state.kind === "sending";
}

// 質問の画面を開いて回答欄を空にするときに、代わりに入れる文。その thread の答えが送信中か送れなかった状態なら、送ろうとした文（value）を返す。
// 回答欄は thread の間で 1 つを使い回すので、送っている間に別の thread の質問を開くと空になり、そのあと送れないと打った文が消えるため
/**
 * @param {AnswerState | null | undefined} state
 * @param {string} id
 * @returns {string}
 */
export function answerDraftFor(state, id) {
  if (!state || state.id !== id || (state.kind !== "sending" && state.kind !== "error")) return "";
  return state.value ?? "";
}

// ⌘Enter で回答欄に入った改行の位置（UTF-16 の単位）。無ければ null。
// 複数行の入力欄（gpui-base の Textarea）は ⌘Enter でもキャレットの位置に改行を入れ、キャレットをその後ろに置いてから submit を呼ぶ。
// 文の途中で押すと、その改行が送る 1 行の「 / 」になり、入力欄にも残るので、submit を受けたらこの位置の 1 文字を消す。
// range は submit を受けたときの selected_range()。範囲を選んでいる（start と end が違う）ときは改行を入れた直後ではないので触らない
/**
 * @param {unknown} value
 * @param {{ start: number, end: number } | null | undefined} range
 * @returns {number | null}
 */
export function submitNewlineAt(value, range) {
  if (typeof value !== "string" || !range || range.start !== range.end) return null;
  const at = range.start - 1;
  return at >= 0 && value[at] === "\n" ? at : null;
}

// 回答欄の文を、coordinator に送る 1 行にする。改行はそのまま送ると Claude Code が貼り付けた文（<pasted_content>）として包むので、
// 行を「 / 」でつなぐ。空の行は落とす。中身が無ければ null
/**
 * @param {string} id
 * @param {string | null | undefined} value
 * @returns {string | null}
 */
export function answerLine(id, value) {
  const body = (value ?? "").split("\n").map((line) => line.trim()).filter(Boolean).join(" / ");
  return body ? `${id} は ${body}${ANSWER_MARK}` : null;
}
