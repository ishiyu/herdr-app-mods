// 中核の送る関数。相手の agent の入力欄に人の書きかけがあれば、agent の退避（Claude Code では Ctrl+S）で退避してから送り、
// 許可の確認などで止まっている（blocked）相手には送らない。待ち・上限・退避の順番はここで組み立て、agent の実装からは入力欄の
// 読み方（inputBoxStateOf）と退避のキーの名前（stashKey）だけを受ける。agent や host を足すたびに同じ手順を書き直さないため。
// agent の実装は lib/agent/agent.ts が渡す（ここから agent.ts を実行時に import すると、agent.ts がここを読む途中で循環する）
import { hostKeys, hostSend, hostSendWaitsForTyping, hostStatus } from "../host.ts";
import { sleepSeconds } from "../sleep.ts";
import type { AgentDriver, DraftBeforeStop, InputBoxState } from "./agent.ts";

export type DraftAgent = Pick<AgentDriver, "inputBoxStateOf" | "stashKey">;

// hc の draft_wait の既定値（秒）。hc send は、人の書きかけがあると、人がそれを送るか消すまで、最後の打鍵からこの秒数まで待つ。
// user が ~/.config/herdr-core/config.toml の draft_wait を延ばしたら、ここも合わせる。短いままだと、退避した後も hc send が
// 待ち続け、その間に人が新しく打って送ると、agent が戻した書きかけに本文がつながる。
// 人の打鍵の途切れを待たない host（hostSendWaitsForTyping が false）では、入力欄がこの秒数変わらなくなるまでここで待つ
export const DRAFT_WAIT_SEC = 60;
// 入力欄を見直す間隔（秒）
export const DRAFT_POLL_SEC = 2;
// 入力欄が変わり続けるときに待つ上限（秒）。画面を読み違えて入力欄が変わり続けて見えても、本文が届かないままにしない。
// 超えたら退避せずに送る（待つ host では、人が打っている間は host の送信も待つ）
export const DRAFT_GIVE_UP_SEC = 600;

// 入力欄の様子が変わったかを比べる値。中身を持つ様子は中身まで比べる
function seenOf(input: InputBoxState): string {
  return JSON.stringify(input);
}

// 画面を host から読めなかったか。送る関数は、入力欄が見えないときと分けて失敗にする
function readFailed(input: InputBoxState): boolean {
  return input.kind === "unreadable" && input.readFailed;
}

// 送る前に退避のキーを押すかを決める。入力欄が DRAFT_WAIT_SEC 秒変わらなければ、人が書きかけを置いたまま離れたとみて押す。
// 人の最後の打鍵の時刻は host から取れないので、入力欄の変化で代える。空になれば（人が送ったか消した）押さない。
// 待つ host では、退避が既にある・入力欄が見えないときは待たずに host の送信の待ちに任せる。待たない host では、そのときも
// 入力欄が変わらなくなるまで待つ（押しはしない。書きかけと混ざりうるのは待つ host と同じ）。
//   stash    押してから送る
//   leave    押さずに送る
//   blocked  許可の確認などで止まっているので送らない
//   failed   host が失敗した
function draftToStash(agent: DraftAgent, terminal: string): "stash" | "leave" | "blocked" | "failed" {
  let status = hostStatus(terminal);
  if (!status.ok) return "failed";
  if (status.status === "blocked") return "blocked";
  const hostWaits = hostSendWaitsForTyping();
  let input: InputBoxState;
  let last: string | null = null;
  let still = 0;
  let waited = 0;
  for (;;) {
    input = agent.inputBoxStateOf(terminal);
    if (readFailed(input)) return "failed";
    if (input.kind === "empty") return "leave";
    if (hostWaits && input.kind !== "filled") return "leave";
    const seen = seenOf(input);
    if (seen === last) {
      still += DRAFT_POLL_SEC;
    } else {
      last = seen;
      still = 0;
    }
    if (still >= DRAFT_WAIT_SEC) break;
    if (waited >= DRAFT_GIVE_UP_SEC) return "leave";
    sleepSeconds(DRAFT_POLL_SEC);
    waited += DRAFT_POLL_SEC;
  }
  // 待っている間に許可の確認などが出ていたら送らない
  status = hostStatus(terminal);
  if (!status.ok) return "failed";
  if (status.status === "blocked") return "blocked";
  return input.kind === "filled" ? "stash" : "leave";
}

// agent の terminal に本文を送る。相手の入力欄に user の書きかけがあっても、書きかけと混ぜずに本文だけを送り、user が打っている
// 途中の入力欄には触らない。相手が agent であることは呼び出し側が入口の isAgentWith で確かめておく。
// hc send は、人の書きかけがあると、人がそれを送るか消すまで（最後の打鍵から DRAFT_WAIT_SEC 秒まで）待ち、その後は入力欄の
// 今の中身の後ろに貼り付けて Enter を押す（入力欄が空かは見ない）。Tern の send は待たずに後ろに足す。だから書きかけを置いたまま
// 人が離れると、書きかけと本文が 1 つの入力として送られる（応答中でも 1 つのキューの入力になる）。
// agent の退避（Claude Code の Ctrl+S〈chat:stash〉）は入力欄の中身を退避して空にし、次の送信の後に入力欄へ戻すので、
// この場合は送る前に押す。hc keys は人が 3 秒ほど打たなければ押し、書きかけを待たないので、押す時機は draftToStash が決める。
// 3 秒で押すと、考えながら打っている途中で入力欄が消え、hc send は人が送るまで待ったうえで、戻した書きかけに本文をつなげる。
// 押さないとき:
//   - 退避が既にある: 入力欄が空だと退避を取り出して本文に混ぜ、書きかけがあると前の退避を上書きして失う。書きかけと混ざりうる
//   - 入力欄が画面に見えない、または DRAFT_GIVE_UP_SEC 秒たっても変わり続ける
// blocked（許可の確認など）の相手には、本文もキーも送らずに失敗する（host の送信の断りに頼らない。ダイアログにキーを送らない）。
// 押した後に送信が失敗しても、書きかけは退避に残り、user の次の送信の後に入力欄へ戻る（画面には退避の印が出る）。送れたら true
export function sendKeepingDraftWith(agent: DraftAgent, terminal: string, text: string, wait?: number): boolean {
  const decision = draftToStash(agent, terminal);
  if (decision === "failed") return false;
  if (decision === "blocked") {
    console.error(`${terminal} は許可の確認などで止まっている（blocked）ので送りませんでした`);
    return false;
  }
  if (decision === "stash" && !hostKeys(terminal, agent.stashKey).ok) return false;
  return hostSend(terminal, text, wait).ok;
}

// 人が相手の入力欄で打っていないと分かっているときに、待たずに書きかけを退避して送る。一覧の回答欄（bin/answer.ts）が使う。
// user は一覧の回答欄で打っているので、sendKeepingDraftWith のように入力欄が DRAFT_WAIT_SEC 秒変わらなくなるのを待つ理由が無い
// （待つと、ターンの後に入力欄に出る次の入力の候補を書きかけと見て、60 秒遅れる）。人の打鍵の途切れを待たない host でも待たない。
// 入力欄に何か見えれば（書きかけでも候補でも）退避のキーを 1 回押す。候補には何も起きず、書きかけは退避されて、送信の後に
// agent が入力欄へ戻す。押さないとき（sendKeepingDraftWith と同じ理由）: 退避が既にある・入力欄が画面に見えない・入力欄が空。
// 待つ host では、人が最後に相手の入力欄で打ってから DRAFT_WAIT_SEC 秒たっていなければ、退避した後も hostSend がその秒数まで待つ。
//   sent     送った
//   blocked  許可の確認などで止まっているので、キーも本文も送っていない（ダイアログにキーを送らない）
//   failed   host が失敗した
export function sendNowKeepingDraftWith(agent: DraftAgent, terminal: string, text: string): "sent" | "blocked" | "failed" {
  const status = hostStatus(terminal);
  if (!status.ok) return "failed";
  if (status.status === "blocked") return "blocked";
  const input = agent.inputBoxStateOf(terminal);
  if (readFailed(input)) return "failed";
  if (input.kind === "filled" && !hostKeys(terminal, agent.stashKey).ok) return "failed";
  return hostSend(terminal, text).ok ? "sent" : "failed";
}

// 入力欄の中身。空の入力欄は "" で、見えなければ null
function boxOf(input: InputBoxState): string | null {
  if (input.kind === "unreadable") return null;
  return input.kind === "empty" ? "" : input.box;
}

// 入力欄の中身（空でない）が、人の書きかけではなく agent が出した次の入力の候補（灰色の文字）かを確かめる。
// 画面は色を落とすので、中身では見分けられない。Claude Code の Ctrl+S（退避）は、書きかけなら退避して入力欄の上に退避の印を出し、
// 候補には何もしない（t096・t098 で実機で確認）。人が打っている途中に押すと打った分が退避に入り、戻すまでに続けて打たれると
// 戻す退避のキーが退避を上書きするので、入力欄が DRAFT_WAIT_SEC 秒変わらなくなってから押す（sendKeepingDraftWith と同じ待ち）。
// 変わったら人が打っているので押さない。書きかけだったら、もう一度退避のキーを押して入力欄に戻す（止めないので、退避に残すと
// user には入力欄が空に見える）。退避のキーが退避でなくなる設定（Claude Code の keybindings.json で chat:stash を別のキーにする）
// では見分けられない
export function draftBeforeStopWith(agent: DraftAgent, terminal: string): DraftBeforeStop {
  const first = agent.inputBoxStateOf(terminal);
  if (first.kind === "stashed") return "stashed";
  if (first.kind !== "filled") return "clear";
  for (let still = 0; still < DRAFT_WAIT_SEC; ) {
    sleepSeconds(DRAFT_POLL_SEC);
    still += DRAFT_POLL_SEC;
    const current = agent.inputBoxStateOf(terminal);
    if (readFailed(current)) return "failed";
    if (current.kind === "stashed") return "stashed";
    if (current.kind === "unreadable") return "unreadable";
    if (current.kind === "empty") return "suggestion";
    if (current.box !== first.box) return "typing";
  }
  if (!hostKeys(terminal, agent.stashKey).ok) return "failed";
  const pressed = agent.inputBoxStateOf(terminal);
  if (readFailed(pressed)) return "failed";
  if (pressed.kind === "filled" && pressed.box === first.box) return "suggestion";
  // 退避された（印が読めなくても、入力欄が変われば退避とみる）。押した後の入力欄（Claude Code 2.1.326 からは退避の印の下に
  // 次の候補が出る）が変わっていなければ、もう一度押して戻す。変わっていれば人が打ち始めたので、押すと打った分で退避を上書きする
  const pressedBox = boxOf(pressed);
  if (pressedBox !== null && boxOf(agent.inputBoxStateOf(terminal)) === pressedBox && hostKeys(terminal, agent.stashKey).ok) {
    const restored = agent.inputBoxStateOf(terminal);
    if (restored.kind === "filled" && restored.box === first.box) return "draft-restored";
  }
  return "draft-stashed";
}
