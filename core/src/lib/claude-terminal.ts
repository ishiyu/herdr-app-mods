// claude が前面で動いている terminal を見分け、その terminal に本文を送る。_lib.sh の claude_with_in・is_claude_with・DRAFT_WAIT_SEC・
// DRAFT_POLL_SEC・DRAFT_GIVE_UP_SEC・input_box_of・input_box_is_empty・input_box_stashed・draft_to_stash・send_keeping_draft の写しで、
// bash のコマンド（answer・handoff・pr-watch など）が使うので bash の側も残る。変えるときは両方を直す。
// なぜ送る前に確かめるか・なぜ書きかけを退避するかは _lib.sh の説明のとおり
import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { hostGet, hostKeys, hostScreen, hostSend, hostStatus } from "./host.ts";
import { isBlank, trimEndSpaces } from "./text.ts";

// terminal の前面で、prompt ファイルを渡された claude が動いているか。
//   running     動いている
//   stopped     動いていない（terminal がもう無い not_found を含む）
//   unreadable  hc から読めなかった。「動いていない」と同じに扱うと、message が動いている claude の横に同じ会話をもう 1 本起こす
export type ClaudeWith = "running" | "stopped" | "unreadable";

// hostGet の JSON が、前面で <prompt> を渡された claude が動いている terminal か。_lib.sh の claude_with_in と同じ判定で、
// 変えるときは両方を直す。state が live、foreground.argv[0] の最後の名前が claude、かつ argv の要素のうち最後の名前が prompt の
// ファイル名と同じもの（改行を含む要素は claude_with_in が 1 行ずつ読むので除く）の中に、prompt のパスと同じ文字列か、
// フォルダの実体のパスが prompt のフォルダの実体のパスと同じものがあること。実体で比べるのは、古い置き場（.local/hc-projects。
// 新しい置き場への symlink）を通したパスで起動した claude も動いているとみなすため。prompt のファイル自体は symlink にしないので、
// フォルダまでたどる
export function claudeWithIn(terminal: unknown, prompt: string): boolean {
  if (typeof terminal !== "object" || terminal === null) return false;
  const t = terminal as { state?: unknown; foreground?: { argv?: unknown } | null };
  const argv = t.foreground?.argv;
  if (t.state !== "live" || !Array.isArray(argv) || typeof argv[0] !== "string" || lastName(argv[0]) !== "claude") return false;
  const name = lastName(prompt);
  const candidates = argv.filter((a): a is string => typeof a === "string" && lastName(a) === name && !a.includes("\n"));
  if (candidates.includes(prompt)) return true;
  let promptDir: string | null | undefined;
  for (const candidate of candidates) {
    // prompt のフォルダの実体は、比べる候補が出たときに 1 回だけ作る
    if (promptDir === undefined) promptDir = realDirOf(prompt);
    if (promptDir === null) return false;
    const dir = realDirOf(candidate);
    if (dir !== null && dir === promptDir) return true;
  }
  return false;
}

// bash の ${path##*/} と同じく、最後の / の後ろ
function lastName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

// パスのフォルダの実体のパス（_lib.sh の claude_with_in の cd -P <フォルダ> && pwd -P と同じ）。フォルダが無い・読めない・
// フォルダでないときと、相対パス（claude の作業フォルダが分からないので、どこから見たフォルダか決まらない）では作れないので null
function realDirOf(path: string): string | null {
  if (!path.startsWith("/")) return null;
  try {
    const real = realpathSync(dirname(path));
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

// host_send は相手がシェルだと本文をコマンドとして実行させてしまうので、送る前に必ず確かめる。
// terminal が無い（再起動で消えた）のは普通に起きる状態なので、「動いていない」に数える
export function isClaudeWith(terminal: string, prompt: string): ClaudeWith {
  // _lib.sh の is_claude_with と同じく hc の stderr は捨てる（動いていない terminal の not_found を出さない）
  const got = hostGet(terminal, "ignore");
  if (!got.ok) return got.code === 3 ? "stopped" : "unreadable";
  let parsed: unknown;
  try {
    parsed = JSON.parse(got.json);
  } catch {
    // _lib.sh の claude_with_in と同じく、読めない JSON は前面で claude が動いている terminal とはみなさない
    return "stopped";
  }
  return claudeWithIn(parsed, prompt) ? "running" : "stopped";
}

// hc の draft_wait の既定値（秒）。hc send は、人の書きかけがあると、人がそれを送るか消すまで、最後の打鍵からこの秒数まで待つ
export const DRAFT_WAIT_SEC = 60;
// 入力欄を見直す間隔（秒）
export const DRAFT_POLL_SEC = 2;
// 入力欄が変わり続けるときに待つ上限（秒）。超えたら退避せずに hc send に任せる
export const DRAFT_GIVE_UP_SEC = 600;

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

// 外の sleep を起動して待つ（テストの偽物の sleep が PATH から効く）
export function sleepSeconds(seconds: number): void {
  const result = spawnSync("sleep", [String(seconds)], { stdio: "inherit" });
  if (result.error) throw result.error;
}

// bash の $(...) と同じく、画面の末尾の改行を落とす。inputBoxOf・inputBoxStashed に渡す画面はこれで読む
export function screenOf(terminal: string): string | null {
  const read = hostScreen(terminal);
  return read.ok ? read.screen.replace(/\n+$/, "") : null;
}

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
// 途中の入力欄には触らない。相手が claude であることは呼び出し側が isClaudeWith で確かめておく。押さないときと、押した後に
// hc send が失敗したときに書きかけがどうなるかは _lib.sh の send_keeping_draft の説明のとおり。送れたら true
export function sendKeepingDraft(terminal: string, text: string, wait?: number): boolean {
  const decision = draftToStash(terminal);
  if (decision === "failed") return false;
  if (decision === "stash" && !hostKeys(terminal, "ctrl+s").ok) return false;
  return hostSend(terminal, text, wait).ok;
}
