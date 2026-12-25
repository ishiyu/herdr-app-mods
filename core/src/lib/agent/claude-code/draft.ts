// claude の入力欄にある人の書きかけを、claude の Ctrl+S（chat:stash）で退避してから送る・確かめる。
// 書きかけを退避する理由は sendKeepingDraft の説明に書く
import { hostKeys, hostSend, hostStatus } from "../../host.ts";
import { sleepSeconds } from "../../sleep.ts";
import { inputBoxIsEmpty, inputBoxOf, inputBoxStashed, screenOf } from "./input-box.ts";

// hc の draft_wait の既定値（秒）。hc send は、人の書きかけがあると、人がそれを送るか消すまで、最後の打鍵からこの秒数まで待つ。
// user が ~/.config/herdr-core/config.toml の draft_wait を延ばしたら、ここも合わせる。短いままだと、退避した後も hc send が
// 待ち続け、その間に人が新しく打って送ると、claude が戻した書きかけに本文がつながる
export const DRAFT_WAIT_SEC = 60;
// 入力欄を見直す間隔（秒）
export const DRAFT_POLL_SEC = 2;
// 入力欄が変わり続けるときに待つ上限（秒）。画面を読み違えて入力欄が変わり続けて見えても、本文が届かないままにしない。
// 超えたら退避せずに hc send に任せる（人が打っている間は hc send も待つ）
export const DRAFT_GIVE_UP_SEC = 600;

// 送る前に Ctrl+S で書きかけを退避するかを決める。入力欄が DRAFT_WAIT_SEC 秒変わらなければ、人が書きかけを置いたまま離れたと
// みて押す。人の最後の打鍵の時刻は hc から取れないので、入力欄の変化で代える。空になれば（人が送ったか消した）押さない。
//   stash   押す
//   leave   押さない
//   failed  hc が失敗した
export function draftToStash(terminal: string): "stash" | "leave" | "failed" {
  let status = hostStatus(terminal);
  if (!status.ok) return "failed";
  if (status.status === "blocked") return "leave";
  let last = "";
  let still = 0;
  let waited = 0;
  for (;;) {
    const screen = screenOf(terminal);
    if (screen === null) return "failed";
    if (inputBoxStashed(screen)) return "leave";
    const box = inputBoxOf(screen);
    if (box === null || inputBoxIsEmpty(box)) return "leave";
    if (box === last) {
      still += DRAFT_POLL_SEC;
    } else {
      last = box;
      still = 0;
    }
    if (still >= DRAFT_WAIT_SEC) break;
    if (waited >= DRAFT_GIVE_UP_SEC) return "leave";
    sleepSeconds(DRAFT_POLL_SEC);
    waited += DRAFT_POLL_SEC;
  }
  // 待っている間に許可の確認などが出ていたら押さない
  status = hostStatus(terminal);
  if (!status.ok) return "failed";
  return status.status === "blocked" ? "leave" : "stash";
}

// claude の terminal に本文を送る。相手の入力欄に user の書きかけがあっても、書きかけと混ぜずに本文だけを送り、user が打っている
// 途中の入力欄には触らない。相手が claude であることは呼び出し側が入口の isAgentWith で確かめておく。
// hc send は、人の書きかけがあると、人がそれを送るか消すまで（最後の打鍵から DRAFT_WAIT_SEC 秒まで）待ち、その後は入力欄の
// 今の中身の後ろに貼り付けて Enter を押す（入力欄が空かは見ない）。だから書きかけを置いたまま人が離れると、書きかけと本文が
// 1 つの入力として送られる（応答中でも 1 つのキューの入力になる）。
// claude の Ctrl+S（chat:stash）は入力欄の中身を退避して空にし、次の送信の後に入力欄へ戻すので、この場合は送る前に押す。
// hc keys は人が 3 秒ほど打たなければ押し、書きかけを待たないので、押す時機は draftToStash が決める。3 秒で押すと、
// 考えながら打っている途中で入力欄が消え、hc send は人が送るまで待ったうえで、claude が戻した書きかけに本文をつなげる。
// 押さないとき:
//   - 退避が既にある（inputBoxStashed）: 入力欄が空だと退避を取り出して本文に混ぜ、書きかけがあると前の退避を上書きして
//     失う。書きかけと混ざりうるが、hc send の待ちに任せる
//   - blocked（許可の確認など）: hc send が断るので送らずに失敗する。ダイアログにキーを送らない
//   - 入力欄が画面に見えない、または DRAFT_GIVE_UP_SEC 秒たっても変わり続ける: hc send の待ちに任せる
// 押した後に hc send が失敗しても、書きかけは退避に残り、user の次の送信の後に入力欄へ戻る（画面には退避の印が出る）。送れたら true
export function sendKeepingDraft(terminal: string, text: string, wait?: number): boolean {
  const decision = draftToStash(terminal);
  if (decision === "failed") return false;
  if (decision === "stash" && !hostKeys(terminal, "ctrl+s").ok) return false;
  return hostSend(terminal, text, wait).ok;
}

// 人が相手の入力欄で打っていないと分かっているときに、待たずに書きかけを退避して送る。一覧の回答欄（bin/answer.ts）が使う。
// user は一覧の回答欄で打っているので、sendKeepingDraft のように入力欄が DRAFT_WAIT_SEC 秒変わらなくなるのを待つ理由が無い
// （待つと、ターンの後に入力欄に出る次の入力の候補を書きかけと見て、60 秒遅れる）。入力欄に何か見えれば（書きかけでも候補でも）
// Ctrl+S を 1 回押す。候補には何も起きず、書きかけは退避されて、送信の後に claude が入力欄へ戻す。
// 押さないとき（sendKeepingDraft と同じ理由）: 退避が既にある・入力欄が画面に見えない・入力欄が空。
// 人が最後に相手の入力欄で打ってから DRAFT_WAIT_SEC 秒たっていなければ、退避した後も hostSend がその秒数まで待つ。
//   sent     送った
//   blocked  許可の確認などで止まっているので、キーも本文も送っていない（hc send が断る。ダイアログにキーを送らない）
//   failed   hc が失敗した
export function sendNowKeepingDraft(terminal: string, text: string): "sent" | "blocked" | "failed" {
  const status = hostStatus(terminal);
  if (!status.ok) return "failed";
  if (status.status === "blocked") return "blocked";
  const screen = screenOf(terminal);
  if (screen === null) return "failed";
  if (!inputBoxStashed(screen)) {
    const box = inputBoxOf(screen);
    if (box !== null && !inputBoxIsEmpty(box) && !hostKeys(terminal, "ctrl+s").ok) return "failed";
  }
  return hostSend(terminal, text).ok ? "sent" : "failed";
}

// Ctrl+S を押し、画面を読み直して、入力欄の中身が退避されたかを返す。中身が人の書きかけなら退避され、claude が出した次の入力の
// 候補なら何も起きない（2.1.327 で確認）
//   failed      押せなかった
//   unread      押した後の画面が読めない
//   stashed     退避の印が出た（書きかけだった）
//   suggestion  印が出ない（候補だった）
export function pressStash(terminal: string): "failed" | "unread" | "stashed" | "suggestion" {
  if (!hostKeys(terminal, "ctrl+s").ok) return "failed";
  const screen = screenOf(terminal);
  if (screen === null) return "unread";
  return inputBoxStashed(screen) ? "stashed" : "suggestion";
}

// 止める前に、入力欄に止めると消えるもの（人の書きかけ・退避）が無いかを確かめた結果
//   clear           画面が読めない・入力欄が見えない・入力欄が空。確かめる物が無い
//   suggestion      入力欄の中身は claude が出した次の入力の候補だった（Ctrl+S で何も起きない）か、待つ間に入力欄が空になった
//                   （人が送ったか消した。呼び出し側が状態を見直す）
//   stashed         退避の印がある
//   unreadable      待つ間に入力欄が見えなくなった（ダイアログなどが出ている）
//   typing          待つ間に入力欄の中身が変わった（人が打っている）
//   draft-restored  人の書きかけだった。退避して確かめた後、もう一度押して入力欄に戻した
//   draft-stashed   人の書きかけだった。退避して確かめた後、入力欄に戻せなかった
//   failed          待つ間・押した後の画面が hc から読めない、または最初の Ctrl+S を押せない（理由は hc が stderr に出す）
export type DraftBeforeStop = "clear" | "suggestion" | "stashed" | "unreadable" | "typing" | "draft-restored" | "draft-stashed" | "failed";

// 入力欄の中身（空でない）が、人の書きかけではなく claude が出した次の入力の候補（灰色の文字）かを確かめる。
// 画面は色を落とすので、中身では見分けられない。claude の Ctrl+S（退避）は、書きかけなら退避して入力欄の上に退避の印を出し、
// 候補には何もしない（t096・t098 で実機で確認）。人が打っている途中に押すと打った分が退避に入り、戻すまでに続けて打たれると
// 戻す Ctrl+S が退避を上書きするので、入力欄が DRAFT_WAIT_SEC 秒変わらなくなってから押す（sendKeepingDraft と同じ待ち）。
// 変わったら人が打っているので押さない。書きかけだったら、もう一度 Ctrl+S を押して入力欄に戻す（止めないので、退避に残すと
// user には入力欄が空に見える）。Ctrl+S が退避でなくなる設定（keybindings.json で chat:stash を別のキーにする）では見分けられない
export function draftBeforeStop(terminal: string): DraftBeforeStop {
  const first = screenOf(terminal);
  if (first === null) return "clear";
  if (inputBoxStashed(first)) return "stashed";
  const box = inputBoxOf(first);
  if (box === null || inputBoxIsEmpty(box)) return "clear";
  for (let still = 0; still < DRAFT_WAIT_SEC; ) {
    // sendKeepingDraft と同じく外の sleep で待つ
    sleepSeconds(DRAFT_POLL_SEC);
    still += DRAFT_POLL_SEC;
    const screen = screenOf(terminal);
    if (screen === null) return "failed";
    if (inputBoxStashed(screen)) return "stashed";
    const current = inputBoxOf(screen);
    if (current === null) return "unreadable";
    if (inputBoxIsEmpty(current)) return "suggestion";
    if (current !== box) return "typing";
  }
  if (!hostKeys(terminal, "ctrl+s").ok) return "failed";
  const screen = screenOf(terminal);
  if (screen === null) return "failed";
  if (!inputBoxStashed(screen) && inputBoxOf(screen) === box) return "suggestion";
  // 退避された（印が読めなくても、入力欄が変われば退避とみる）。押した後の入力欄（2.1.326 からは次の候補が出る）が変わって
  // いなければ、もう一度押して戻す。変わっていれば人が打ち始めたので、押すと打った分で退避を上書きする
  const pressed = inputBoxOf(screen);
  const again = screenOf(terminal);
  if (again !== null && pressed !== null && inputBoxOf(again) === pressed && hostKeys(terminal, "ctrl+s").ok) {
    const restored = screenOf(terminal);
    if (restored !== null && !inputBoxStashed(restored) && inputBoxOf(restored) === box) return "draft-restored";
  }
  return "draft-stashed";
}
