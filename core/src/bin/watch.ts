// waiting を報告した thread が、完了見込みの時刻を過ぎても次の報告をしていなければ、coordinator に知らせる（checkOverdue）。
// 一度も報告していない thread の会話の記録に STALL_MIN 分行が足されていなければ、止まっているとみて同じく知らせる（checkStalled）。
// thread の報告のうち、記録したが coordinator に送れなかったもの（許可の確認などで止まっていた）を送り直す（checkPendingReports）。
// coordinator の会話が止まっていれば、prompt cache が切れる前に、延ばす時間帯（既定は平日 9〜21 時）なら短い入力を送って cache を
// 延ばし、時間帯の外で会話が大きければ知らせて、user に引き継ぎを提案させる（checkCache）。
// 報告した thread の会話も、同じ時間帯に同じ形で延ばす（checkThreadCache。決め方は bin/thread-keepalive）。
// open が coordinator の terminal の子として起動し、coordinator の claude の PID を渡す。見張りはこの PID のプロセスが
// 終わったら終わるので、coordinator が動いている間だけ見張り、coordinator が止まっていた間に過ぎたものは、次に開いたときの
// 見張りで知らせる。
// hc の子が親と一緒に終わるのは、親の terminal の program が終わったときだけ。user は terminal のシェルで open を打つので、
// program はそのシェルで、claude が終わってシェルに戻っても terminal は終わらない。hc に任せると、開き直すたびに見張りが増える。
// 同じ project の見張りは 1 本にする。起動したら、前の見張りが動いていれば止めて、PID を project の watch.pid に書く。
// watch.pid が自分の PID でなくなった見張りは終わる（ほぼ同時に 2 本起動して、互いに止め合わなかったとき）。
// 入口は拡張子の無い watch（open の起動の引数・前の見張りの見分け（ps の /bin/watch <project> ）が名前で指すため）で、import されたら動く。
//
// 常駐するので、1 周期の負担を小さく保つ。ファイルの読み書きと時刻の計算はこのプロセスの中で行い、周期ごとに起動するのは sleep だけ。
// まだ報告していない thread のうち記録の更新時刻が新しいものは、最後の行から STALL_MIN 分たつ時刻（STALL_DUE）を過ぎたときだけ
// 記録を読む。coordinator の会話の記録は、最後の応答から IDLE_MIN 分たつ時刻にだけ読む（checkCache）。thread の会話の記録は、
// 補助が書いた次に見る時刻を過ぎた thread があるときだけ、補助が読む（checkThreadCache）。
// coordinator の terminal の確かめ（hc get）や thread の terminal の確かめは、知らせる候補があるときだけ行う。
//
// 古い見張り（bash の版）と同じ project で入れ替わることがあるので、書くファイルの形（watch.pid・overdue-notified・stall-notified・
// stall-due・keepalive-state・keepalive.log・handoff-proposed）と、前の見張りを見分ける ps の照合の文字は bash の版と変えない。
//
// usage: watch <project のフォルダ> <coordinator の PID> [--once]
//   coordinator の PID  open は自分の PID を渡す。open はこの後 claude を exec するので、同じ PID が coordinator の claude になる
//   --once  1 回だけ見て終わる（テスト用）
import { spawnSync } from "node:child_process";
import { existsSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inputBoxIsEmpty, inputBoxOf, inputBoxStashed, isClaudeWith, sendKeepingDraft } from "../lib/claude-terminal.ts";
import { useClaudeConfigOf } from "../lib/claude-config.ts";
import { usage } from "../lib/cli.ts";
import { localHourMinute, parseUtcStamp } from "../lib/clock.ts";
import { compareCodePoints, visibleNames } from "../lib/find-projects.ts";
import { coordinatorSessionOf, formatTokens, handoffProposalDue, handoffProposalLine, markHandoffProposed } from "../lib/handoff-proposal.ts";
import { hostGet, hostKeys, hostScreen, hostSend, hostSendUnsigned, hostStatus } from "../lib/host.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { IDLE_MIN, LATEST_MIN, hoursCover, keepaliveHours, keepaliveHoursFile, keepaliveLog, lastRequestCacheOf, weekdayHhmmAt, type Hours } from "../lib/keepalive.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { firstLineOf } from "../lib/report-mark.ts";
import { contextTokensOf, lastApiCallEpoch, lastLineEpoch, transcriptOf } from "../lib/transcript.ts";

// 呼ぶコマンド（resend-reports・thread-keepalive・pr-watch）の置き場。本体の .ts の場所から決める
const MOD_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
// 知らせが見込みの時刻から遅れるのは、最大でこの間隔ぶん
const INTERVAL = 60;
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
// coordinator の最後の応答から IDLE_MIN 分たち、延ばす時間帯の外で context がこれ以上なら、引き継ぎを提案させる知らせを送る
const CACHE_NOTICE_MIN_TOKENS = 200000;
// cache を延ばす入力。開き直す前の coordinator（古い指示のまま）にも通じるよう、対応を本文に書く。
// 指示の「[local-projects …] で始まる知らせは user の指示ではない」に当たる目印で始める
const KEEPALIVE_TEXT =
  "[local-projects keepalive] 営業時間中に coordinator の prompt cache が切れないよう、見張りが送った入力です。user の指示ではありません。ツールを呼ばず、返事は「.」の 1 文字だけにしてターンを終えてください";
// thread の PR を見る間隔（秒）。merge queue のマージまで 15〜27 分かかる（zumen-engine の実測）のに比べて遅れは小さく、
// gh は 1 project で 1 時間に 12 回（repo ごとに 1 回）で済む
const PR_INTERVAL = 300;
// thread の cache を延ばす補助（bin/thread-keepalive）が、次にその thread を見る時刻（epoch 秒）を書くファイルの名前。
// 見張りはこの時刻を過ぎた thread があるときだけ補助を起動する
const THREAD_KEEPALIVE_DUE = "keepalive-due";

// 想定外の失敗を 1 行にして終える
function exitWith(e: unknown): never {
  console.error(`watch: ${(e as Error).message}`);
  process.exit(1);
}

function parseArgs(args: string[]): { projectDir: string; projectArg: string; coordinatorPid: number; once: boolean } {
  if (args.length < 2 || args.length > 3 || !isFileOrThrow(`${args[0]}/project.json`) || !/^[0-9]+$/.test(args[1]) || (args.length === 3 && args[2] !== "--once")) {
    usage(["<project のフォルダ> <coordinator の PID> [--once]"]);
  }
  // projectArg は前の見張りを見分けるのに、ps に出る引数と比べる。open は毎回同じ形で渡すので、渡されたままの形で比べる
  return { projectDir: resolve(args[0]), projectArg: args[0], coordinatorPid: Number(args[1]), once: args.length === 3 };
}

const { projectDir, projectArg, coordinatorPid, once } = (() => {
  try {
    return parseArgs(process.argv.slice(2));
  } catch (e) {
    exitWith(e);
  }
})();
// 動いている見張りの PID
const pidFile = `${projectDir}/watch.pid`;
// いま扱っている機会。「<会話の id> <最後の応答の epoch 秒> <状態>」の 1 行で、状態は decided（記録に残した）か
// waiting-<理由>（送れずに次の周期で見直す）。見張りが入れ替わっても同じ機会を 2 度記録しないよう、ファイルに置く
const keepaliveStateFile = `${projectDir}/keepalive-state`;

// 周期をまたいで持つ値。時刻はどれも壁時計の epoch 秒（PC の sleep の間も進む）
//   cacheDue        次に coordinator の会話の記録を読む時刻。読むのは、最後に読んだ応答の時刻から IDLE_MIN 分たったとき。その間に
//                   新しい応答があっても、その応答から IDLE_MIN 分たつのはもっと後なので見逃さない。記録の更新時刻では決めない:
//                   Claude Code は止まっている会話の記録も先頭の metadata の行を書き直し、行が増えないまま更新時刻が進む
//                   （2026-11-17 に、最後の応答の約 41 分後に進んだ）ので、50 分たったかを更新時刻で見ると機会を見送る
//   cacheSession    cacheDue のときに見ていた会話の id
//   keepaliveDraft  前の周期に見た、空でない入力欄の中身。次の周期（INTERVAL 秒後。claude-terminal.ts の DRAFT_WAIT_SEC と同じ
//                   60 秒）にも同じなら、人が書きかけを置いたまま離れたか、入力の候補とみて、退避してから送る
//   prDue           次に thread の PR を見る時刻。0 なので起動した周期にすぐ見る（coordinator が止まっていた間の変化を拾う）
const resident = { cacheDue: 0, cacheSession: "", keepaliveDraft: "", prDue: 0 };

const nowSec = (): number => Math.floor(Date.now() / 1000);
const lastName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

// 数でない・無い時刻は 0 とみなす（bash の版の [[ =~ ^[0-9]+$ ]] || due=0 と同じ）
function dueOf(file: string): number {
  const due = firstLineOf(file);
  return /^[0-9]+$/.test(due) ? Number(due) : 0;
}

// threads/t*/<名前> のうちファイルであるもののパス。bash の glob と同じく名前の順
function threadFiles(name: string): string[] {
  return visibleNames(`${projectDir}/threads`)
    .filter((id) => id.startsWith("t"))
    .sort(compareCodePoints)
    .map((id) => `${projectDir}/threads/${id}/${name}`)
    .filter(isFileOrThrow);
}

// この見張りが続けてよいか。coordinator の claude が動いていて、watch.pid が自分の PID のときだけ続ける。
// coordinator は kill -0 と同じく、確かめられなければ（EPERM を含む）動いていないとみなす
function inCharge(): boolean {
  try {
    process.kill(coordinatorPid, 0);
  } catch {
    return false;
  }
  return firstLineOf(pidFile) === String(process.pid);
}

// 同じ project の前の見張りが動いていれば止め、この見張りの PID を watch.pid に書く。
// 前の見張りは前の coordinator の PID を見ているので、開き直した後は次の周期で自分から終わるが、最大 INTERVAL 秒残り、
// coordinator が別の terminal でまだ動いていれば終わらない。残っている間に同じ知らせを送らないよう、ここで止める。
// watch.pid の PID は、見張りが止まった後にほかのプロセスに使い回されることがあるので、ps で同じ project の見張りと確かめてから止める。
// bash の版の見張り（/bin/watch を bash が動かす）も、この版（bun が動かす）も、ps の行に「/bin/watch <project の引数> 」が入る
function replacePreviousWatch(): void {
  const previous = firstLineOf(pidFile);
  if (/^[0-9]+$/.test(previous) && previous !== String(process.pid) && alive(Number(previous))) {
    const ps = spawnSync("ps", ["-o", "command=", "-p", previous], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
    if (ps.error) throw ps.error;
    if (ps.status === 0 && ps.stdout.includes(`/bin/watch ${projectArg} `)) {
      // hc の子の見張りは自分のプロセスグループの先頭なので、グループごと止め、待っている sleep を最大 INTERVAL 秒残さない。
      // 先頭でなければ（テストで裏で起動したときなど）見張りだけを止める。確かめた後に前の見張りが自分で終わっていると
      // どちらも失敗するが、止める目的は果たしている
      try {
        process.kill(-Number(previous));
      } catch {
        try {
          process.kill(Number(previous));
        } catch {
          // 前の見張りはもう終わっている
        }
      }
    }
  }
  writeFileSync(pidFile, `${process.pid}\n`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// 知らせを送る coordinator の terminal。coordinator の claude が動いていなければ null。送れないときは印を書かず、次の見張りで送り直す
function coordinatorReady(): string | null {
  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  return coordinator !== "" && isClaudeWith(coordinator, `${projectDir}/coordinator-prompt.md`) === "running" ? coordinator : null;
}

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
function overdueReports(now: number): { dir: string; key: string; expectedAt: string; status: string; summary: string; at: string }[] {
  const reports = [];
  for (const file of threadFiles("status.json")) {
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

function checkOverdue(): void {
  const pending = overdueReports(nowSec()).filter((report) => report.key !== firstLineOf(`${report.dir}/${MARK}`));
  if (pending.length === 0) return;
  const coordinator = coordinatorReady();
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
    writeFileSync(`${report.dir}/${MARK}`, `${report.key}\n`);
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
function stalledThreads(now: number): { dir: string; updated: Date }[] {
  const stalled = [];
  for (const file of threadFiles("thread.json")) {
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
    if (now < dueOf(`${dir}/${STALL_DUE}`)) continue;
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
function checkStalled(): void {
  const pending = stalledThreads(nowSec())
    .map((thread) => ({ ...thread, terminal: terminalStateOf(thread.dir) }))
    .filter((thread) => thread.terminal.status !== "blocked");
  if (pending.length === 0) return;
  const coordinator = coordinatorReady();
  if (coordinator === null) return;
  for (const thread of pending) {
    if (!inCharge()) return;
    const id = lastName(thread.dir);
    const text = `[thread ${id} stalled] 起動してから一度も報告が無く、会話の記録が ${STALL_MIN} 分以上更新されていません（最後の更新 ${localHourMinute(thread.updated)}）。thread の terminal: ${thread.terminal.text}。message で進み具合を聞いてください（brief が届かないまま止まっていた thread は、それを受けて作業フォルダの brief.md から着手します）。聞いても報告が無い、または thread の terminal が live でないなら user に伝えてください。`;
    if (!sendKeepingDraft(coordinator, text)) {
      console.error(`${id} が止まっていることを coordinator に送れませんでした。次の見張りで送り直します`);
      continue;
    }
    writeFileSync(`${thread.dir}/${STALL_MARK}`, "");
  }
}

// この機会（会話と最後の応答の組）の状態（decided か waiting-<理由>）。keepalive-state が別の機会のものなら空
function keepaliveStateOf(session: string, last: number): string {
  const [recordedSession = "", recordedLast = "", ...state] = firstLineOf(keepaliveStateFile).split(/[ \t]+/);
  return recordedSession === session && recordedLast === String(last) ? state.join(" ") : "";
}

type Opportunity = { session: string; last: number; idle: number; tokens: number };

// この機会を記録（keepalive.log）に 1 行足して済ませる。済んでいれば足さない。理由は、sent なら、入力欄が空なら -、
// 書きかけを退避したら stash、候補だったら suggestion
function keepaliveDecided(chance: Opportunity, result: "sent" | "skipped", reason: string): void {
  if (keepaliveStateOf(chance.session, chance.last) === "decided") return;
  keepaliveLog(projectDir, { result, reason, minutes: chance.idle, tokens: chance.tokens, session: chance.session, target: "coordinator" });
  writeFileSync(keepaliveStateFile, `${chance.session} ${chance.last} decided\n`);
}

// いま送れない理由を残し、次の周期で見直す。LATEST_MIN 分を過ぎても送れなければ、この理由で記録に残す
function keepaliveWaiting(chance: Opportunity, reason: string): void {
  writeFileSync(keepaliveStateFile, `${chance.session} ${chance.last} waiting-${reason}\n`);
  resident.cacheDue = 0;
}

// bash の $(...) と同じく、画面の末尾の改行を落とす
function screenOf(terminal: string): string | null {
  const read = hostScreen(terminal);
  return read.ok ? read.screen.replace(/\n+$/, "") : null;
}

// 延ばす時間帯なら、prompt cache が切れる前に coordinator へ短い入力を送り、cache を 1 時間延ばす。切れた後の最初の入力は
// 会話の全体を書き直し（opus 5.5 では書き込みが読み込みの 40 倍の単価。150k で約 1 ドル）、延ばす入力は読むだけ（約 0.04 ドル）で済む。
// coordinator 自身の要求なので、前置き（system prompt・ツール・履歴）は必ず同じで、statusline の cache の残りと一覧の丸もそのまま正しい。
// ターンが終わるので、見ていない coordinator では herdr-app の通知（toast と完了の音）が出うる。会話を headless で分岐させて
// 読ませる形（claude -p --resume --fork-session）なら画面に触れないが、coordinator と同じ版の実行ファイル・同じ引数で呼ばないと
// 前置きが合わず、外れるたびに会話の全体を書き直すので、この形にしている。
// 時間帯の外なら outside-hours を返し、呼び出し側は引き継ぎの提案に回る。時間帯の中なら、送れなくても handled（引き継ぎの提案は
// 送らない。延ばす見込みがあるときに「あと数分で切れる」と知らせると、要らない引き継ぎを提案させる）。
// 時間帯は送る時刻で見るので、9 時より前に使われた会話も 9 時を過ぎてから延ばす。機会を逃した後に初めて見た機会は、逃した時刻
// （最後の応答から IDLE_MIN 分）で見る。
// 送らないとき:
//   - 利用枠を超えて usage credits を使っている（最後の要求の cache の寿命が 1h でない。5m なら既に切れている）、
//     利用枠の上限などで最後の応答が API のエラー: 送っても読めないか断られる
//   - 作業中（要求のたびに延びる）・許可待ちなど、待ちでない: 次の周期で見直す
//   - 退避（inputBoxStashed）がある: Ctrl+S は前の退避を上書きするか取り出し、送ると退避が入力欄に戻る。次の周期で見直す
//   - 入力欄が空でなく、前の周期から変わった（人が打っている途中かもしれない）: 次の周期で見直す
// 入力欄が前の周期から変わらなければ Ctrl+S を押してから送る。中身は人の書きかけか、claude が turn の後に出す次の入力の候補
// （灰色の文字。hc read は色を落とすので見分けられない）。書きかけなら退避され、送った後に claude が入力欄へ戻す。候補なら
// Ctrl+S は何もせず、hc send の本文は候補とつながらずに届く（2.1.327 で確認）。押す前に見分けられないので、候補でも 1 周期待つ。
// 押すのは sendKeepingDraft と同じく、入力欄が DRAFT_WAIT_SEC 秒変わらなかったときだけにし、打っている途中の入力欄を消さない。
// sendKeepingDraft を使わないのは、入力欄が変わり続けると最大 DRAFT_GIVE_UP_SEC 秒この周期を止め、その後は退避せずに送って
// 書きかけと混ぜるため。人が打っていれば、その人の送信で cache は延びる
function keepCacheWarm(chance: Opportunity, hours: Hours, now: number, transcript: string): "outside-hours" | "handled" {
  let state = keepaliveStateOf(chance.session, chance.last);
  const at = chance.idle >= LATEST_MIN && state !== "decided" ? weekdayHhmmAt(chance.last + IDLE_MIN * 60) : weekdayHhmmAt(now);
  if (!hoursCover(hours, at.weekday, at.hhmm)) {
    keepaliveDecided(chance, "skipped", "outside-hours");
    return "outside-hours";
  }
  if (state === "decided") return "handled";
  if (chance.idle >= LATEST_MIN) {
    keepaliveDecided(chance, "skipped", state.startsWith("waiting-") ? state.slice("waiting-".length) : "late");
    return "handled";
  }
  const request = lastRequestCacheOf(transcript);
  if (request === null) return "handled";
  if (request.ttl !== "1h") {
    keepaliveDecided(chance, "skipped", `ttl-${request.ttl}`);
    return "handled";
  }
  if (request.apiError) {
    keepaliveDecided(chance, "skipped", "api-error");
    return "handled";
  }
  const coordinator = coordinatorReady();
  if (coordinator === null) {
    keepaliveWaiting(chance, "not-running");
    return "handled";
  }
  const status = hostStatus(coordinator);
  state = status.ok ? status.status : "";
  if (state !== "idle" && state !== "done") {
    keepaliveWaiting(chance, state === "" ? "unknown" : state);
    return "handled";
  }
  if (!inCharge()) return "handled";
  let screen = screenOf(coordinator);
  const box = screen === null ? null : inputBoxOf(screen);
  if (screen === null || box === null) {
    keepaliveWaiting(chance, "screen");
    return "handled";
  }
  if (inputBoxStashed(screen)) {
    keepaliveWaiting(chance, "stashed");
    return "handled";
  }
  let reason = "-";
  if (!inputBoxIsEmpty(box)) {
    if (box !== resident.keepaliveDraft) {
      resident.keepaliveDraft = box;
      keepaliveWaiting(chance, "draft");
      return "handled";
    }
    if (!hostKeys(coordinator, "ctrl+s").ok) {
      keepaliveWaiting(chance, "send-failed");
      return "handled";
    }
    // 記録に、書きかけを退避したか、候補だったかを残す
    screen = screenOf(coordinator);
    reason = screen === null ? "ctrl-s" : inputBoxStashed(screen) ? "stash" : "suggestion";
  }
  resident.keepaliveDraft = "";
  if (!hostSend(coordinator, KEEPALIVE_TEXT).ok) {
    console.error("prompt cache を延ばす入力を coordinator に送れませんでした。次の見張りで送り直します");
    keepaliveWaiting(chance, "send-failed");
    return "handled";
  }
  keepaliveDecided(chance, "sent", reason);
  return "handled";
}

// coordinator の会話が IDLE_MIN 分止まったら、延ばす時間帯なら cache を延ばす（keepCacheWarm）。
// 時間帯の外で context が大きければ、prompt cache が切れる前に知らせて、user に引き継ぎを提案させる。
// 切れた後の最初の入力は会話の全体を書き直すが、引き継げば約 110k から始められる。引き継ぎの progress を書くターンも、
// cache が温かいうちでないと書き直しを払う。知らせのターンで cache は 1 時間延びる。
// 記録を読むのは cacheDue の時刻だけ。読んで最後の応答から IDLE_MIN 分たっていなければ、たつ時刻まで読まない。たっていれば
// 延ばすか知らせるかを決め、次は IDLE_MIN 分後に読む（延ばした入力の応答や新しい応答は、そのとき拾う）。延ばせない・送れないときは
// 次の周期で読み直す
function checkCache(): void {
  const session = coordinatorSessionOf(projectDir);
  if (session === null) return;
  // /clear などで会話が変わったら、すぐに読む
  if (session !== resident.cacheSession) {
    resident.cacheSession = session;
    resident.cacheDue = 0;
  }
  const now = nowSec();
  if (now < resident.cacheDue) return;
  const transcript = transcriptOf(session);
  if (transcript === null) return;
  // 応答がまだ無い（会話を始めた直後）・記録を読めないときは、数分おいて読み直す
  resident.cacheDue = now + 300;
  const last = lastApiCallEpoch(session);
  if (last === null) return;
  const tokens = contextTokensOf(session);
  if (tokens === null) return;
  if (now - last < IDLE_MIN * 60) {
    resident.cacheDue = now + IDLE_MIN * 60 - (now - last);
    return;
  }
  resident.cacheDue = now + IDLE_MIN * 60;
  const chance = { session, last, idle: Math.floor((now - last) / 60), tokens };
  const hours = keepaliveHours();
  if (hours.kind === "hours") {
    if (keepCacheWarm(chance, hours.hours, now, transcript) === "handled") return;
  } else if (hours.kind === "invalid") {
    console.error(`prompt cache を延ばす時間帯の設定（${keepaliveHoursFile()}）の書式が違うので、延ばしていません`);
    keepaliveDecided(chance, "skipped", "setting");
  }
  if (chance.idle < IDLE_MIN || chance.idle >= LATEST_MIN) return;
  if (!handoffProposalDue(projectDir, session, tokens, CACHE_NOTICE_MIN_TOKENS)) return;

  // 作業中・許可待ちの coordinator には送らない。次の周期で見直す
  resident.cacheDue = 0;
  const coordinator = coordinatorReady();
  if (coordinator === null) return;
  const status = hostStatus(coordinator);
  if (!status.ok || (status.status !== "idle" && status.status !== "done")) return;
  if (!inCharge()) return;
  const text = `[local-projects cache] coordinator の最後の応答から ${chance.idle} 分たち、context は ${formatTokens(tokens)} です。あと数分で prompt cache が切れ、次の入力で会話の全体を書き直します。user に次の 1 行だけを返し、ほかの作業はしないでください: ${handoffProposalLine(tokens)}`;
  if (!sendKeepingDraft(coordinator, text)) {
    console.error("引き継ぎの提案の知らせを coordinator に送れませんでした。次の見張りで送り直します");
    return;
  }
  resident.cacheDue = now + IDLE_MIN * 60;
  markHandoffProposed(projectDir, session, tokens);
}

// 呼ぶたびに読み込むコマンドを起動する。終了コードを返す。checkPrs・checkThreadCache・checkPendingReports の補助を別のコマンドに
// するのは、常駐の見張りは起動したときのコードで動き続けるが、呼ぶたびに読み込むコマンドなら bin/ を直した後の呼び出しから
// 新しいコードで動くため
function runCommand(name: string, commandArgs: string[], stdout: "inherit" | "ignore" = "inherit"): number {
  const result = spawnSync(`${MOD_DIR}/bin/${name}`, commandArgs, { stdio: ["inherit", stdout, "inherit"] });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

// PR_INTERVAL ごとに thread の PR を見て、変化を coordinator に知らせる（bin/pr-watch）
function checkPrs(): void {
  const now = nowSec();
  if (now < resident.prDue) return;
  resident.prDue = now + PR_INTERVAL;
  if (!inCharge()) return;
  if (runCommand("pr-watch", [projectDir]) !== 0) console.error(`thread の PR を見られませんでした（${PR_INTERVAL} 秒後に見直します）`);
}

// 報告した thread の prompt cache が切れる前に、延ばす入力を送る（bin/thread-keepalive）。どの thread に送るか・いつ送るかは
// 補助が決め、次に見る時刻を thread の THREAD_KEEPALIVE_DUE に書く。ここはその時刻を過ぎた thread を集めるだけにし、
// 時刻を過ぎた thread が無い周期はプロセスを起動しない。報告の無い thread（status.json が無い）は、作業中か止まっている
// （checkStalled が知らせる）ので見ない
function checkThreadCache(): void {
  const now = nowSec();
  const dirs = threadFiles("status.json")
    .map((file) => dirname(file))
    .filter((dir) => now >= dueOf(`${dir}/${THREAD_KEEPALIVE_DUE}`));
  if (dirs.length === 0) return;
  if (!inCharge()) return;
  if (runCommand("thread-keepalive", [projectDir, ...dirs]) !== 0) {
    console.error("thread の prompt cache を延ばす補助が失敗しました（次の周期で見直します）");
  }
}

// thread の報告のうち、記録したが coordinator に送れなかったもの（threads/<id>/report-pending。bin/report が残す）を送り直す。
// 送り直しは bin/resend-reports に任せ、ここは残っているかを見るだけにする（無い周期はプロセスを起動しない）
function checkPendingReports(): void {
  if (threadFiles("report-pending").length === 0) return;
  if (!inCharge()) return;
  // 送れなければ report-pending が残り、次の周期で送り直す。理由は resend-reports が stderr に出す
  runCommand("resend-reports", [projectDir], "ignore");
}

const CHECKS: [string, () => void][] = [
  ["checkPendingReports", checkPendingReports],
  ["checkOverdue", checkOverdue],
  ["checkStalled", checkStalled],
  ["checkCache", checkCache],
  ["checkThreadCache", checkThreadCache],
  ["checkPrs", checkPrs],
];

try {
  // 見張りの環境に HC_TERMINAL_ID は無いが、ほかから起動されても知らせを <hc from> で囲ませず、目印で始まる入力にする
  hostSendUnsigned();
  // project が Claude の設定フォルダを持つなら、会話の記録などをそこで引き、子の claude も同じアカウントで動かす
  useClaudeConfigOf(projectDir);
  // terminal の題名を出す。名前の無い hc の子は、一覧（my-agents）で題名か program 名で出るので、題名が無いと program 名になり、
  // 何の子か分からない。行頭の `<project>/` は、親の coordinator の行（`project:<project>`）の下では一覧が落とす。
  // 周期の間は外の sleep で止まるので、書きかけを残さないよう stdout に直接書く
  writeSync(1, `\x1b]0;${lastName(projectDir)}/見張り 報告の遅れを知らせる\x07`);
  replacePreviousWatch();
  while (inCharge()) {
    for (const [name, check] of CHECKS) {
      // 1 つの確かめが想定外の理由で失敗しても、見張りを終わらせない（終わると coordinator を開き直すまで見張りが無くなる）
      try {
        check();
      } catch (e) {
        console.error(`watch: ${name} が失敗しました（次の周期で見直します）: ${(e as Error).message}`);
      }
    }
    if (once) break;
    // 外の sleep で待つ。グループごと止められたときに一緒に止まり、テストは PATH の偽物で待ちを操れる
    const slept = spawnSync("sleep", [String(INTERVAL)], { stdio: "inherit" });
    if (slept.error) throw slept.error;
  }
} catch (e) {
  exitWith(e);
}
