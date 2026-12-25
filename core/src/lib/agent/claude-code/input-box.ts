// claude の画面の入力欄の読み方
import { hostScreen } from "../../host.ts";
import { isBlank, trimEndSpaces } from "../../text.ts";

// 画面から claude の入力欄を取り出す。入力欄は、画面の最後の「❯」で始まる行から、その下の罫線（「─」で始まる行）の手前まで。
// 見つからなければ null
export function inputBoxOf(screen: string): string | null {
  let box = "";
  let state: "none" | "open" | "closed" = "none";
  for (const line of screen.split("\n")) {
    if (line.startsWith("❯")) {
      box = line;
      state = "open";
    } else if (state === "open") {
      if (line.startsWith("─")) state = "closed";
      else box += `\n${line}`;
    }
  }
  return state === "closed" ? box : null;
}

// 入力欄に書きかけが無いか。claude は「❯」の後ろに NBSP を置く。入力がキューにある間に空の入力欄に出るヒント
// （「Press up to 」で始まる）は書きかけとみなさない
export function inputBoxIsEmpty(box: string): boolean {
  const text = (box.startsWith("❯") ? box.slice(1) : box).replaceAll("\u00a0", "");
  return isBlank(text) || text.startsWith("Press up to ");
}

// 入力欄に退避（claude の Ctrl+S）があるか。claude は入力欄の上の罫線のすぐ上の行の右端に「› stashed」か「draft stashed」と出す。
// 会話の中の同じ文字列を拾わないよう、その行だけを見る
export function inputBoxStashed(screen: string): boolean {
  let above = "";
  let previous = "";
  let marker = "";
  for (const line of screen.split("\n")) {
    if (line.startsWith("❯") && previous.startsWith("─")) marker = above;
    above = previous;
    previous = line;
  }
  marker = trimEndSpaces(marker);
  return marker.endsWith("draft stashed") || marker.endsWith("› stashed");
}

// bash の $(...) と同じく、画面の末尾の改行を落とす。inputBoxOf・inputBoxStashed に渡す画面はこれで読む
export function screenOf(terminal: string): string | null {
  const read = hostScreen(terminal);
  return read.ok ? read.screen.replace(/\n+$/, "") : null;
}

// 空白を除いた文字列。除くのは IFS の 4 字（空白・タブ・改行・CR）と NBSP（U+00A0。claude は入力欄の「❯」の後ろに置く）だけ
export function withoutSpaces(text: string): string {
  return text.replace(/[ \t\n\r\u00a0]/g, "");
}

// 画面の入力欄に <本文> が入っているか。長い本文は入力欄に末尾の数十行だけが見え、行は画面の幅で折り返されて続きの行は字下げされる。
// だから空白を除いて、入力欄の中身が本文の末尾と一致するかで見る
export function inputBoxHolds(screen: string, message: string): boolean {
  const box = inputBoxOf(screen);
  if (box === null) return false;
  const shown = withoutSpaces(box.startsWith("❯") ? box.slice(1) : box);
  return shown !== "" && withoutSpaces(message).endsWith(shown);
}

// 画面を 1 回読んだときの入力欄。上から順に判定する
//   unreadable  画面が読めない・入力欄が見えない（ダイアログなどが出ている）
//   stashed     退避の印がある
//   filled      入力欄が空でない。中身（box）は人の書きかけか、claude が出した次の入力の候補（画面は色を落とすので見分けられない）
//   empty       入力欄が空
export type InputBoxState = { kind: "unreadable" } | { kind: "stashed" } | { kind: "filled"; box: string } | { kind: "empty" };

export function inputBoxStateOf(terminal: string): InputBoxState {
  const screen = screenOf(terminal);
  const box = screen === null ? null : inputBoxOf(screen);
  if (screen === null || box === null) return { kind: "unreadable" };
  if (inputBoxStashed(screen)) return { kind: "stashed" };
  return inputBoxIsEmpty(box) ? { kind: "empty" } : { kind: "filled", box };
}
