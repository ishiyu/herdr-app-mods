// 報告の遅れと止まりの知らせの部品。中核の見張り（core/src/bin/watch.ts）が monitor/monitors.json の登録から読み込み、周期ごとに回す。
// waiting を報告した thread が、完了見込みの時刻を過ぎても次の報告をしていなければ、coordinator に知らせる（checkOverdue）。
// 一度も報告していない thread の会話の記録に STALL_MIN 分行が足されていなければ、止まっているとみて同じく知らせる（checkStalled）。
//
// 見張りは常駐するので、1 周期の負担を小さく保つ。まだ報告していない thread のうち記録の更新時刻が新しいものは、最後の行から
// STALL_MIN 分たつ時刻（STALL_DUE）を過ぎたときだけ記録を読む。coordinator の terminal の確かめや thread の terminal の確かめは、
// 知らせる候補があるときだけ行う。
//
// 古い見張り（bash の版）と同じ project で入れ替わることがあるので、書くファイルの形（overdue-notified・stall-notified・stall-due）は
// bash の版と変えない。
//
// 確かめを 2 つに分けるのは、checkOverdue が投げても checkStalled を回すため。name は見張りが失敗のときに出す文に入る
import { existsSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Monitor, MonitorTick } from "../../../core/src/lib/monitor.ts";
import {
  dueEpochOf,
  firstLineOf,
  hostGet,
  jqRaw,
  jqRawOrEmpty,
  lastLineEpoch,
  localHourMinute,
  parseUtcStamp,
  readProjectConfig,
  readyCoordinator,
  sendKeepingDraft,
  threadFilesNamed,
  transcriptOf,
} from "../../../core/src/lib/monitor-api.ts";

// 知らせ済みの印。中身は見張りの印（報告の時刻と見込みの組）1 行
const MARK = "overdue-notified";
// 一度も報告していない thread を止まっているとみなす、会話の記録に行が足されていない分数。thread は 5 分を超える待ちの前に
// waiting を報告する決まりなので、報告の無いまま記録が 10 分止まるのは、起動直後の取り消しで brief が入力欄に戻った（t044）か、
// 報告せずに止まったとき
const STALL_MIN = 10;
// 止まっていると知らせ済みの印。thread ごとに 1 回だけ知らせる
const STALL_MARK = "stall-notified";
// 次にその thread の会話の記録を読む時刻（epoch 秒。最後の行の時刻 + STALL_MIN 分）を書く、thread のフォルダのファイルの名前。
// それまでに行が足されても、止まったとみなせるのはその行から STALL_MIN 分たつもっと後なので、読まなくても見逃さない。
// 毎周期読まないのは、thread は最初の報告まで長く作業し、その間は記録の更新時刻が新しいので、毎周期すべての記録を読むことになるため。
// ファイルに置くのは、見張りが入れ替わっても消えないようにするため（bin/thread-keepalive の keepalive-due と同じ形）
const STALL_DUE = "stall-due";

const lastName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

// thread の terminal の様子。text は「<terminal> <state>・<status>」か「<terminal> 見つからない」で、coordinator は一覧を見られない
// ので知らせに添える。status は hc の状態（status.state。無ければ空）
function terminalStateOf(dir: string): { text: string; status: string } {
  const terminal = jqRawOrEmpty(readProjectConfig(`${dir}/thread.json`).terminal);
  const got = terminal === "" ? null : hostGet(terminal, "ignore");
  if (got === null || !got.ok) return { text: `${terminal} 見つからない`, status: "" };
  let parsed: { state?: unknown; status?: { state?: unknown } | null };
  try {
    parsed = JSON.parse(got.json);
  } catch {
    return { text: `${terminal} 見つからない`, status: "" };
  }
  const status = jqRawOrEmpty(parsed.status?.state);
  const state = typeof parsed.state === "string" ? parsed.state : "";
  return { text: `${terminal} ${state}${status === "" ? "" : `・${status}`}`, status };
}

// 見込みを過ぎた waiting の報告。key は見張りの印（報告の時刻と見込みの組）なので、次の報告があれば別の見張りになり、また知らせられる。
// 読めない status.json は飛ばして stderr に出す
function overdueReports(
  projectDir: string,
  now: number,
): { dir: string; key: string; expectedAt: string; status: string; summary: string; at: string }[] {
  const reports = [];
  for (const file of threadFilesNamed(projectDir, "status.json")) {
    try {
      const report = readProjectConfig(file);
      if (report.status !== "waiting" || report.expectedAt === undefined || report.expectedAt === null) continue;
      const expectedAt = parseUtcStamp(String(report.expectedAt));
      if (expectedAt.getTime() / 1000 > now) continue;
      reports.push({
        dir: dirname(file),
        key: `expected ${jqRaw(report.at)} ${jqRaw(report.expectedAt)}`,
        expectedAt: localHourMinute(expectedAt),
        status: jqRaw(report.status),
        summary: jqRaw(report.summary),
        at: localHourMinute(parseUtcStamp(String(report.at))),
      });
    } catch {
      console.error(`${file} を読めません`);
    }
  }
  return reports;
}

function checkOverdue({ projectDir, now, inCharge }: MonitorTick): void {
  const pending = overdueReports(projectDir, now).filter((report) => report.key !== firstLineOf(`${report.dir}/${MARK}`));
  if (pending.length === 0) return;
  const coordinator = readyCoordinator(projectDir);
  if (coordinator === null) return;
  for (const report of pending) {
    // 1 件送るのに数十秒かかることがある（書きかけを待つ）。その間に新しい見張りに替わっていたら、残りはそちらに任せる
    if (!inCharge()) return;
    const id = lastName(report.dir);
    const text =
      `[thread ${id} overdue] 完了見込みの時刻（${report.expectedAt}）を過ぎても報告がありません。` +
      `最後の報告: ${report.status} — ${report.summary}（${report.at}）。thread の terminal: ${terminalStateOf(report.dir).text}。message で進み具合を聞いてください（返事を待つ間は user に知らせなくてよい）。` +
      "聞いても報告が無い、または thread の terminal が live でないなら user に伝えてください。";
    if (!sendKeepingDraft(coordinator, text)) {
      console.error(`${id} の報告の遅れを coordinator に送れませんでした。次の見張りで送り直します`);
      continue;
    }
    // 片付け（bin/cleanup）が thread のフォルダを移した直後などで書けなくても、残りの thread の知らせは続ける
    try {
      writeFileSync(`${report.dir}/${MARK}`, `${report.key}\n`);
    } catch (e) {
      console.error(`${id} の ${MARK} を書けません（thread のフォルダが移ったか消えた）: ${(e as Error).message}`);
    }
  }
}

// 一度も報告が無く（status.json が無い）、会話の記録に STALL_MIN 分より前から行が足されていない thread と、最後の更新の時刻
// （記録を読んだなら最後の行の時刻、読まなかったなら記録の更新時刻）。知らせ済みの印がある thread と、会話の記録が見つからない
// thread（会話の id が無い・記録が消えた）は除く。
// 記録の更新時刻が STALL_MIN 分より古ければ、読まずに止まっているとみなす（Claude Code の記録の書き直しは更新時刻を進めるだけで、
// 更新時刻が古ければ行も足されていない）。新しければ、更新時刻は書き直しで進んだだけかもしれないので、STALL_DUE の時刻を
// 過ぎていれば記録から最後の行の時刻を読んで決め、まだ STALL_MIN 分たっていなければ、たつ時刻を STALL_DUE に書く。
// 最後の行は応答の行に限らない。API への送信が記録に入った後、応答が返る前に取り消された会話（最後の行が api-request かそれより前）も、
// 行が足されなくなった時刻で止まったとみなすため
function stalledThreads(projectDir: string, now: number): { dir: string; updated: Date }[] {
  const stalled = [];
  for (const file of threadFilesNamed(projectDir, "thread.json")) {
    const dir = dirname(file);
    if (existsSync(`${dir}/status.json`) || existsSync(`${dir}/${STALL_MARK}`)) continue;
    let session: string;
    try {
      session = jqRawOrEmpty(readProjectConfig(file).sessionId);
    } catch {
      console.error(`${file} を読めません`);
      continue;
    }
    if (session === "") continue;
    const transcript = transcriptOf(session);
    if (transcript === null) continue;
    let modified: Date | null;
    try {
      modified = statSync(transcript).mtime;
    } catch {
      // 調べる間に記録が消えた。下で記録を読めずに、次の周期で読み直す
      modified = null;
    }
    if (modified !== null && now * 1000 - modified.getTime() > STALL_MIN * 60 * 1000) {
      stalled.push({ dir, updated: modified });
      continue;
    }
    if (now < dueEpochOf(`${dir}/${STALL_DUE}`)) continue;
    // 読めないときは STALL_DUE を書かず、次の周期で読み直す
    const last = lastLineEpoch(transcript);
    if (last === null) {
      console.error(
        `${lastName(dir)} の会話の記録から最後の行の時刻を読めません（時刻を持つ行が無いか、記録を読めない）。止まっているかを決めず、次の周期で読み直します: ${transcript}`,
      );
      continue;
    }
    if (now - last >= STALL_MIN * 60) {
      stalled.push({ dir, updated: new Date(last * 1000) });
      continue;
    }
    // 片付け（bin/cleanup）が thread のフォルダを移した直後などで書けなくても、見張りを止めない。書けなければ次の周期で読み直すだけで、
    // 判定は変わらない
    try {
      writeFileSync(`${dir}/${STALL_DUE}`, `${last + STALL_MIN * 60}\n`);
    } catch {
      console.error(`${lastName(dir)} の ${STALL_DUE} を書けません（thread のフォルダが移ったか消えた）。次の周期で記録を読み直します`);
    }
  }
  return stalled;
}

// 一度も報告していないまま止まっている thread を coordinator に知らせる。最初のターンが取り消されて brief が入力欄に
// 戻った thread（t044）や、報告せずに止まった thread を、原因を問わず拾う。許可の確認などで止まっている（hc の状態が
// blocked）thread は、sidebar の「Needs you」と macOS の通知で user に見えているので知らせない（許可が済んだ後も
// 止まっていれば、次の見張りで知らせる）
function checkStalled({ projectDir, now, inCharge }: MonitorTick): void {
  const pending = stalledThreads(projectDir, now)
    .map((thread) => ({ ...thread, terminal: terminalStateOf(thread.dir) }))
    .filter((thread) => thread.terminal.status !== "blocked");
  if (pending.length === 0) return;
  const coordinator = readyCoordinator(projectDir);
  if (coordinator === null) return;
  for (const thread of pending) {
    if (!inCharge()) return;
    const id = lastName(thread.dir);
    const text = `[thread ${id} stalled] 起動してから一度も報告が無く、会話の記録が ${STALL_MIN} 分以上更新されていません（最後の更新 ${localHourMinute(thread.updated)}）。thread の terminal: ${thread.terminal.text}。message で進み具合を聞いてください（brief が届かないまま止まっていた thread は、それを受けて作業フォルダの brief.md から着手します）。聞いても報告が無い、または thread の terminal が live でないなら user に伝えてください。`;
    if (!sendKeepingDraft(coordinator, text)) {
      console.error(`${id} が止まっていることを coordinator に送れませんでした。次の見張りで送り直します`);
      continue;
    }
    try {
      writeFileSync(`${thread.dir}/${STALL_MARK}`, "");
    } catch (e) {
      console.error(`${id} の ${STALL_MARK} を書けません（thread のフォルダが移ったか消えた）: ${(e as Error).message}`);
    }
  }
}

export default {
  checks: [
    { name: "checkOverdue", run: checkOverdue },
    { name: "checkStalled", run: checkStalled },
  ],
} satisfies Monitor;
