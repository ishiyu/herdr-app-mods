// 報告した thread の会話が止まっていれば、prompt cache が切れる前に、延ばす時間帯（keepalive.ts の keepaliveHours。coordinator と
// 同じ設定）なら短い入力を送って cache を延ばす。見張り（bin/watch の checkThreadCache）が、次に見る時刻を過ぎた thread を
// 渡して呼ぶ。thread ごとに、次に見る時刻（epoch 秒）を threads/<id>/keepalive-due に書く。
// 入口は拡張子の無い thread-keepalive（見張りがパスを名前で指す。動いている bash の版の見張りも同じ名前で呼ぶ）で、import されたら動く。
//
// 延ばす理由: thread に続きを頼む・質問の答えを送るときに cache が切れていると、受けたターンが会話の全体を書き直す
// （opus 5.5 で 200k なら約 1.4 ドル）。context が大きければ、bin/message は再開せずに新しい thread に引き継ぐ（引き継いだ thread は
// 作業の文脈を失い、読み直しにも費用がかかる）。延ばす入力は読むだけで済む（200k で約 0.05 ドル）。
//
// 送る相手（2026-12 の t155 で、直近 14 日の 479 本の thread の記録をなぞって決めた。根拠は t155 の報告）:
//   - needs-you・blocked・waiting を報告した thread: 延ばす時間帯の終わりまで延ばし続ける。答え・続きが来るのを待っている
//   - done を報告した thread: 報告から DONE_KEEP_MIN 分の間だけ（1 回だけ）延ばす。done の後の続きの依頼は報告の直後に多く、
//     延ばし続けると、続きの来ない大半の thread に払い続ける
//   - 報告していない thread・引き継いだ thread（superseded）には送らない
// 送らないとき（coordinator の keepCacheWarm と同じ考え方）:
//   - 最後の応答から IDLE_MIN 分たっていない（まだ切れない）・LATEST_MIN 分を過ぎた（切れているかもしれない。送ると会話の全体を
//     書き直す）
//   - 最後の要求の cache の寿命が 1h でない（usage credits を使っている）・最後の応答が API のエラー
//   - thread の claude が動いていない・作業中・許可待ち: 作業中なら要求のたびに延びる。ターンを終えてバックグラウンドの
//     コマンドだけが動いている（hc に working と出る）ときも送らない
//   - 入力欄が空でない・退避がある: coordinator と違い、Ctrl+S で退避してまでは送らない。thread の claude は次の入力の候補を
//     切って起動する（launch_thread）ので、入力欄に中身があれば人の書きかけで、触らない
// 送った入力では、thread の報告の印を消さない（bin/prompt-submitted）、done の付け直しの判定で人の入力に数えない
// （bin/turn-stopped）。一覧の見出しと cleanup の判定を変えないため。
// 機会（会話と最後の応答の組）ごとに、project の keepalive.log に 1 行残す（相手の列は thread の id）。
//
// 見張りは起動したときのコードで動き続けるので、送り方を直したときに開き直さなくても効くよう、別のコマンドにしている。
//
// usage: thread-keepalive <project のフォルダ> <thread のフォルダ>...
// 終了コード: 全部決められた 0、決められない thread があった 1、usage 2
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { claudeWithIn, inputBoxIsEmpty, inputBoxOf, inputBoxStashed } from "../lib/claude-terminal.ts";
import { useClaudeConfigOf } from "../lib/claude-config.ts";
import { usage } from "../lib/cli.ts";
import { parseUtcStamp } from "../lib/clock.ts";
import { hostGet, hostScreen, hostSend, hostSendUnsigned } from "../lib/host.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { IDLE_MIN, LATEST_MIN, hoursCover, keepaliveHours, keepaliveLog, lastRequestCacheOf, weekdayHhmmAt, type KeepaliveHours } from "../lib/keepalive.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { firstLineOf } from "../lib/report-mark.ts";
import { contextTokensOf, lastApiCallEpoch, transcriptOf } from "../lib/transcript.ts";

// done の報告から延ばす分数。報告の直後の機会（最後の応答から 50〜55 分）は入り、その次（100 分過ぎ）は入らない
const DONE_KEEP_MIN = 60;
// 会話の記録を読めないときに読み直すまでの秒数
const RETRY_SEC = 300;
// 送る相手でない thread（報告の status が superseded など）を次に見るまでの秒数。報告の status はもう変わらない
const NEVER_SEC = 30 * 86400;
// 1 行で送る（複数行は貼り付けとして <pasted_content> に包まれる）。thread の指示より前に起動した thread にも通じるよう、
// 対応を本文に書く。thread の指示の「ターンを終える前に必ず報告する」に当たらないよう、report を打たないことも書く
const KEEPALIVE_TEXT =
  "[local-projects keepalive] 営業時間中に thread の prompt cache が切れないよう、見張りが送った入力です。user や coordinator の依頼ではありません。ツールを呼ばず、report も打たず、返事は「.」の 1 文字だけにしてターンを終えてください";
const DUE_NAME = "keepalive-due";
// いま扱っている機会。「<会話の id> <最後の応答の epoch 秒> <状態>」の 1 行で、状態は decided（記録に残した）か
// waiting-<理由>（送れずに次の周期で見直す）
const STATE_NAME = "keepalive-state";

const lastName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function dueAt(dir: string, epoch: number): void {
  writeFileSync(`${dir}/${DUE_NAME}`, `${epoch}\n`);
}

// この機会の状態（decided か waiting-<理由>）。記録が別の機会のものなら空
function stateOf(dir: string, session: string, last: number): string {
  const [recordedSession = "", recordedLast = "", ...state] = firstLineOf(`${dir}/${STATE_NAME}`).split(/[ \t]+/);
  return recordedSession === session && recordedLast === String(last) ? state.join(" ") : "";
}

// 決めるのに要る thread の事実。status.json・thread.json を読めなければ投げる（その thread は決められない）
function threadFacts(dir: string): { status: string; reportedAt: number; session: string; terminal: string } {
  const report = readProjectConfig(`${dir}/status.json`);
  const thread = readProjectConfig(`${dir}/thread.json`);
  let reportedAt = 0;
  // 時刻の無い・形の違う報告は、done から延ばす時間をもう過ぎたものとして扱う（bash の版の try fromdateiso8601 catch 0 と同じ）
  if (typeof report.at === "string") {
    try {
      reportedAt = parseUtcStamp(report.at).getTime() / 1000;
    } catch {
      reportedAt = 0;
    }
  }
  return {
    status: jqRawOrEmpty(report.status),
    reportedAt,
    session: jqRawOrEmpty(thread.sessionId),
    terminal: jqRawOrEmpty(thread.terminal),
  };
}

function keepThreadWarm(projectDir: string, dir: string, hours: KeepaliveHours, now: number): void {
  const { status, reportedAt, session, terminal } = threadFacts(dir);
  if (!["needs-you", "blocked", "waiting", "done"].includes(status)) {
    dueAt(dir, now + NEVER_SEC);
    return;
  }
  const transcript = session === "" ? null : transcriptOf(session);
  const last = transcript === null ? null : lastApiCallEpoch(session);
  const tokens = last === null ? null : contextTokensOf(session);
  if (terminal === "" || transcript === null || last === null || tokens === null) {
    dueAt(dir, now + RETRY_SEC);
    return;
  }
  if (now - last < IDLE_MIN * 60) {
    dueAt(dir, last + IDLE_MIN * 60);
    return;
  }
  const idle = Math.floor((now - last) / 60);
  // この機会を記録に 1 行足して済ませ、IDLE_MIN 分後に見直す（新しい応答があれば、その応答から数える）
  const decided = (result: "sent" | "skipped", reason: string): void => {
    keepaliveLog(projectDir, { result, reason, minutes: idle, tokens, session, target: lastName(dir) });
    writeFileSync(`${dir}/${STATE_NAME}`, `${session} ${last} decided\n`);
    dueAt(dir, now + IDLE_MIN * 60);
  };
  // いま送れない理由を残し、次の周期で見直す。LATEST_MIN 分を過ぎても送れなければ、この理由で記録に残す
  const waiting = (reason: string): void => {
    writeFileSync(`${dir}/${STATE_NAME}`, `${session} ${last} waiting-${reason}\n`);
    dueAt(dir, now);
  };

  const state = stateOf(dir, session, last);
  if (state === "decided") {
    dueAt(dir, now + IDLE_MIN * 60);
    return;
  }
  if (hours.kind === "invalid") return decided("skipped", "setting");
  // off なら記録に残さない（coordinator と同じ）
  if (hours.kind === "off") {
    dueAt(dir, now + IDLE_MIN * 60);
    return;
  }
  // 機会を逃した後に初めて見た機会は、逃した時刻（最後の応答から IDLE_MIN 分）で時間帯を見る
  const at = weekdayHhmmAt(idle >= LATEST_MIN ? last + IDLE_MIN * 60 : now);
  if (!hoursCover(hours.hours, at.weekday, at.hhmm)) return decided("skipped", "outside-hours");
  if (idle >= LATEST_MIN) return decided("skipped", state.startsWith("waiting-") ? state.slice("waiting-".length) : "late");
  if (status === "done" && now - reportedAt > DONE_KEEP_MIN * 60) return decided("skipped", "done");
  const request = lastRequestCacheOf(transcript);
  if (request === null) throw new Error(`会話の記録を読めません: ${transcript}`);
  if (request.ttl !== "1h") return decided("skipped", `ttl-${request.ttl}`);
  if (request.apiError) return decided("skipped", "api-error");

  const got = hostGet(terminal, "ignore");
  if (!got.ok) {
    if (got.code === 3) return decided("skipped", "not-running");
    return waiting("hc");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(got.json);
  } catch {
    // claude_with_in と同じく、読めない JSON は前面で claude が動いている terminal とはみなさない
    parsed = null;
  }
  if (!claudeWithIn(parsed, `${dir}/system-prompt.md`)) return decided("skipped", "not-running");
  const hcState = jqField(jqField(parsed, "status"), "state");
  const terminalState = hcState === null || hcState === false ? "unknown" : jqRaw(hcState);
  if (terminalState !== "idle" && terminalState !== "done") return waiting(terminalState);
  const read = hostScreen(terminal);
  // bash の $(...) と同じく、画面の末尾の改行を落とす
  const screen = read.ok ? read.screen.replace(/\n+$/, "") : null;
  const box = screen === null ? null : inputBoxOf(screen);
  if (screen === null || box === null) return waiting("screen");
  if (inputBoxStashed(screen)) return waiting("stashed");
  if (!inputBoxIsEmpty(box)) return waiting("draft");
  if (!hostSend(terminal, KEEPALIVE_TEXT).ok) return waiting("send-failed");
  decided("sent", "-");
}

function main(args: string[]): number {
  if (args.length < 2 || !isFileOrThrow(`${args[0]}/project.json`)) {
    usage(["<project のフォルダ> <thread のフォルダ>..."], { exitCode: 2 });
  }
  const projectDir = resolve(args[0]);
  useClaudeConfigOf(projectDir);
  // 本文を <hc from=…> で包ませない。hook（prompt-submitted・turn-stopped）は入力の先頭の目印で見分ける
  hostSendUnsigned();
  const now = Math.floor(Date.now() / 1000);
  const hours = keepaliveHours();
  let failed = false;
  for (const dir of args.slice(1)) {
    try {
      keepThreadWarm(projectDir, dir, hours, now);
    } catch (e) {
      console.error(`${lastName(dir)} の prompt cache を延ばすかを決められませんでした（次の周期で見直します）: ${(e as Error).message}`);
      try {
        dueAt(dir, now);
      } catch {
        // thread のフォルダが消えていれば、見張りはもうこの thread を渡さない
      }
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`thread-keepalive: ${(e as Error).message}`);
  process.exit(1);
}
