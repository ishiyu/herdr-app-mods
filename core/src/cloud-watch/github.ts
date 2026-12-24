// 読む先が GitHub（cloud-watch.conf の SOURCE=github。既定）のときの入力。クラウドの自動実装（plugin autoimpl）が GitHub に残す
// 痕跡（ラベル auto-impl:running・auto-impl:failed と、head が implflow/<issue> の draft PR）を、POLL_SEC ごとに REST で読む。
// クラウドの側は何も送らないので、Workers の設定は要らない。
//
// 見るのは project の cloud-sessions.jsonl（fire-impl-routine.sh が呼ぶたびに 1 行足す）にある、まだ終わっていない呼び出しだけ。
// 終わっていない呼び出しが無い間は gh を呼ばない。ある間は、repo ごとに 1 回の見回りで 3 回（running の issue・failed の issue・
// 新しい順の PR）だけ呼ぶ。同時に走る本数に依らない。PR が 1 ページ（100 本）に収まらないときと、failed が付いた issue を初めて見た
// ときだけ足す（後者は、呼ぶ前から付いていたかを issue の events で確かめる 1 回）。
//
// 判定（judge）:
//   failed が呼んだ後に付いた                   → 止まった
//   running が無く、呼んだ後に作られた PR がある → PR で終わった（running を見る前に終わっていても）
//   running が付いた                             → 着手
//   着手の後に running が外れ、PR も新しい failed も無いまま次の見回りでも同じ
//                                                → 終わり方が分からない（ラベルの付け外しの合間を読んだだけのことがあるので 2 回見る）
//   呼んでから NO_START_MIN 分 running が付かない → 始まらない（着手しないと判定したのとは GitHub からは区別できない）
//   呼んでから NO_END_MIN 分たっても running のまま → 終わりが来ない
//   呼んでから GIVE_UP_MIN 分たっても終わらない → 見るのをやめる
// 同じ issue を呼び直したら、前の呼び出しは見ない（同じラベルを 2 つの呼び出しで読んで、知らせが重ならないように）。
// 呼ぶ前から failed が付いていた issue は、autoimpl が着手しても failed を外さないので、止まったかの判定に failed を使わない。
//
// 状態は project の cloud-github-state.json に持ち、見回りごとに読み直す。知らせを cloud-notice に渡せた（送れたか、送れずに
// 残した）ときだけ書くので、渡せなければ次の見回りで同じ知らせを作り直す。ファイルが無い（初めての起動）ときは、
// いまの状態を控えるだけで知らせない（前からある記録の古い出来事を流さない）。
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHILD_MAX_BUFFER } from "../lib/child-process.ts";
import type { WatchConfig } from "../lib/cloud-watch-config.ts";
import { capNotes, log, readSessions, runCloudNotice, writeAtomic, type SessionRecord } from "./common.ts";

export const RUNNING = "auto-impl:running";
export const FAILED = "auto-impl:failed";
// 終わった（もう見ない）状態。old は記録を初めて見た時点で GIVE_UP_MIN を過ぎていた呼び出し、ignored は実装でない・形の違う行
const FINAL = new Set(["done", "stopped", "ended", "gaveup", "superseded", "old", "ignored"]);

// 形を確かめた実装の呼び出しの記録
export type ImplRecord = { session: string; kind: "impl"; repo: string; issue: number; fired_at: string };
// 呼び出し 1 本の状態（cloud-github-state.json の sessions の値）。failedBefore は failed を見るまで null
export type SessionState = {
  status: string;
  failedBefore?: boolean | null;
  failedBeforeNoted?: boolean;
  goneCount?: number;
  pr?: number;
  noStartNoted?: boolean;
  noEndNoted?: boolean;
};
type RepoState = { failingSince: string; noted: boolean };
export type GithubState = { sessions?: Record<string, SessionState>; repos?: Record<string, RepoState> };
type Observation = { running: boolean; failed: boolean; pr: number | null };
// GitHub を読めない状態がこれだけ続いたら、1 回知らせる
const GH_FAIL_NOTE_MIN = 10;
// PR の一覧を遡る上限のページ数（1 ページ 100 本）
const PULL_PAGES_MAX = 10;
const GH_TIMEOUT_MS = 60000;
const MIN = 60 * 1000;

const KIND: Record<string, string> = { impl: "実装" };
const pageOf = (rec: ImplRecord): string => `https://claude.ai/code/${rec.session}`;
const whoOf = (rec: ImplRecord): string => `${KIND[rec.kind] ?? rec.kind} #${rec.issue}（${rec.repo}）`;
const validRecord = (rec: SessionRecord): rec is ImplRecord =>
  rec.kind === "impl" &&
  typeof rec.repo === "string" &&
  /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rec.repo) &&
  typeof rec.issue === "number" &&
  Number.isInteger(rec.issue) &&
  rec.issue > 0 &&
  typeof rec.fired_at === "string" &&
  Number.isFinite(Date.parse(rec.fired_at));

// 記録の行と前の状態から、この見回りで見る呼び出しを決める。記録から消えた呼び出しの状態は捨てる
export function selectActive(
  records: SessionRecord[],
  sessions: Record<string, SessionState>,
  nowMs: number,
  cfg: WatchConfig,
): { sessions: Record<string, SessionState>; active: ImplRecord[] } {
  const next: Record<string, SessionState> = {};
  const latest = new Map<string, ImplRecord>(); // repo#issue → 最後に呼んだ記録
  const valid: ImplRecord[] = [];
  for (const rec of records) {
    if (!validRecord(rec)) {
      if (!sessions[rec.session]) log(`実装の記録の形でないので見ません: ${JSON.stringify(rec).slice(0, 200)}`);
      next[rec.session] = { status: "ignored" };
      continue;
    }
    valid.push(rec);
    const key = `${rec.repo}#${rec.issue}`;
    const prev = latest.get(key);
    if (!prev || Date.parse(rec.fired_at) >= Date.parse(prev.fired_at)) latest.set(key, rec);
  }
  const active: ImplRecord[] = [];
  for (const rec of valid) {
    let st: SessionState | undefined = sessions[rec.session];
    if (!st) {
      st = nowMs - Date.parse(rec.fired_at) >= cfg.GIVE_UP_MIN * MIN ? { status: "old" } : { status: "fired", failedBefore: null };
    }
    if (!FINAL.has(st.status) && latest.get(`${rec.repo}#${rec.issue}`) !== rec) st = { ...st, status: "superseded" };
    next[rec.session] = st;
    if (!FINAL.has(st.status)) active.push(rec);
  }
  return { sessions: next, active };
}

// 呼び出し 1 本の判定。obs は {running, failed, pr}（pr は呼んだ後に作られた head implflow/<issue> の PR の番号か null）。
// st.failedBefore（呼ぶ前から failed が付いていたか）は、failed が付いているときは呼ぶ側が決めてから渡す
export function judge(
  rec: ImplRecord,
  st: SessionState,
  obs: Observation,
  nowMs: number,
  cfg: WatchConfig,
): { state: SessionState; notes: string[] } {
  const s = { ...st };
  const notes: string[] = [];
  const who = whoOf(rec);
  const page = pageOf(rec);
  const age = nowMs - Date.parse(rec.fired_at);
  if (obs.failed && s.failedBefore === true && !s.failedBeforeNoted) {
    s.failedBeforeNoted = true;
    notes.push(`${who}には呼ぶ前から ${FAILED} が付いている（外さずに呼んだ。着手しても外れないので、止まったかの判定には使わない）`);
  }
  if (obs.failed && s.failedBefore === false) {
    s.status = "stopped";
    notes.push(`${who}は止まった（${FAILED} が付いた。理由は issue のコメントにある）`);
    return { state: s, notes };
  }
  if (!obs.running && obs.pr) {
    s.status = "done";
    s.pr = obs.pr;
    notes.push(`${who}の draft PR #${obs.pr} ができて終わった`);
    return { state: s, notes };
  }
  if (obs.running) {
    s.goneCount = 0;
    if (s.status === "fired") {
      s.status = "started";
      notes.push(`${who}のセッションが着手した（${RUNNING} が付いた）`);
    }
    if (age >= cfg.NO_END_MIN * MIN && !s.noEndNoted) {
      s.noEndNoted = true;
      notes.push(`${who}は呼んでから ${cfg.NO_END_MIN} 分たっても ${RUNNING} が付いたまま（${page} か、issue のラベルを gh で確かめる）`);
    }
  } else if (s.status === "started") {
    s.goneCount = (s.goneCount ?? 0) + 1;
    if (s.goneCount >= 2) {
      s.status = "ended";
      const why = s.failedBefore === true ? `。${FAILED} は呼ぶ前から付いていたので、止まったかは issue のコメントで確かめる` : "";
      notes.push(`${who}は ${RUNNING} が外れたが、呼んだ後の draft PR も ${FAILED} も見えない（${page} か issue のコメントを確かめる${why}）`);
      return { state: s, notes };
    }
  } else if (s.status === "fired" && age >= cfg.NO_START_MIN * MIN && !s.noStartNoted) {
    s.noStartNoted = true;
    notes.push(
      `${who}は呼んでから ${cfg.NO_START_MIN} 分たっても ${RUNNING} が付かない（着手しないと判定したのか、まだ始まっていないのかは GitHub からは区別できない。${page} を見る）`,
    );
  }
  if (age >= cfg.GIVE_UP_MIN * MIN) {
    const where = s.status === "started" ? `${RUNNING} が付いたまま` : "着手が見えない";
    s.status = "gaveup";
    notes.push(`${who}は呼んでから ${cfg.GIVE_UP_MIN} 分たっても終わりが見えない（${where}）ので、見るのをやめる（${page} を見る）`);
  }
  return { state: s, notes };
}

// --- GitHub を読む（gh の REST だけ）

// GitHub の REST の応答のうち読む欄
type GhIssue = { number: number; pull_request?: unknown };
type GhPull = { number: number; head?: { ref?: string } | null; created_at: string };
type GhEvent = { event: string; label?: { name?: string } | null; created_at: string };
type Pull = { number: number; head: string; created: number };

// 応答の形は確かめない（GitHub の REST の形を信じる）
function ghJson<T>(args: string[]): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { timeout: GH_TIMEOUT_MS, maxBuffer: CHILD_MAX_BUFFER, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`gh ${args.join(" ")} が失敗しました: ${String(stderr || err.message).trim().slice(0, 300)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as T);
      } catch {
        reject(new Error(`gh ${args.join(" ")} の出力を JSON として読めません: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

// ラベルの付いた open な issue の番号。issues の一覧には PR も混ざるので除く
async function labeledIssues(repo: string, label: string): Promise<Set<number>> {
  const pages = await ghJson<GhIssue[][]>(["api", "--paginate", "--slurp", `repos/${repo}/issues?state=open&labels=${label}&per_page=100`]);
  return new Set(pages.flat().filter((i) => !i.pull_request).map((i) => i.number));
}

// 作られた時刻が since（ms）以後の PR を、新しい順に [{number, head, created}] で。新しい順に読み、since より古い PR が出たら止める
async function recentPulls(repo: string, sinceMs: number): Promise<Pull[]> {
  const out: Pull[] = [];
  for (let page = 1; page <= PULL_PAGES_MAX; page += 1) {
    const list = await ghJson<GhPull[]>(["api", `repos/${repo}/pulls?state=all&sort=created&direction=desc&per_page=100&page=${page}`]);
    for (const p of list) out.push({ number: p.number, head: p.head?.ref ?? "", created: Date.parse(p.created_at) });
    if (list.length < 100 || Date.parse(list[list.length - 1].created_at) < sinceMs) break;
  }
  return out;
}

// failed が呼んだ時刻（ms）より前に付いたか。最後に付いた時刻で決める。付いた出来事が見つからなければ、前からとみなす
// （止まったと言い切れない。着手の後なら、running が外れたときの「終わり方が分からない」で気付く）
async function failedLabeledBefore(repo: string, issue: number, firedMs: number): Promise<boolean> {
  const pages = await ghJson<GhEvent[][]>(["api", "--paginate", "--slurp", `repos/${repo}/issues/${issue}/events?per_page=100`]);
  const times = pages
    .flat()
    .filter((e) => e.event === "labeled" && e.label?.name === FAILED)
    .map((e) => Date.parse(e.created_at));
  if (times.length === 0) {
    log(`${repo} #${issue} に ${FAILED} が付いた出来事が見つからないので、呼ぶ前から付いていたとみなします`);
    return true;
  }
  return Math.max(...times) < firedMs;
}

// 見回りを 1 回行い、次の状態と知らせを返す
export async function poll({
  records,
  state,
  nowMs,
  cfg,
}: {
  records: SessionRecord[];
  state: GithubState;
  nowMs: number;
  cfg: WatchConfig;
}): Promise<{ state: Required<GithubState>; notes: string[] }> {
  const { sessions, active } = selectActive(records, state.sessions ?? {}, nowMs, cfg);
  const repos: Record<string, RepoState> = {};
  const notes: string[] = [];
  const byRepo = new Map<string, ImplRecord[]>();
  for (const rec of active) byRepo.set(rec.repo, [...(byRepo.get(rec.repo) ?? []), rec]);
  for (const [repo, recs] of byRepo) {
    const since = Math.min(...recs.map((r) => Date.parse(r.fired_at)));
    let running: Set<number>, failed: Set<number>, pulls: Pull[];
    try {
      [running, failed, pulls] = await Promise.all([labeledIssues(repo, RUNNING), labeledIssues(repo, FAILED), recentPulls(repo, since)]);
    } catch (e) {
      const message = (e as Error).message;
      // 読めなければ判定しない（始まらない・終わりが来ないの時間の判定も、読めた見回りで行う）。続けば 1 回知らせる
      const prev = state.repos?.[repo];
      const r = { failingSince: prev?.failingSince ?? new Date(nowMs).toISOString(), noted: prev?.noted ?? false };
      if (!r.noted && nowMs - Date.parse(r.failingSince) >= GH_FAIL_NOTE_MIN * MIN) {
        r.noted = true;
        notes.push(`GitHub（${repo}）のラベルと PR を ${GH_FAIL_NOTE_MIN} 分以上読めていないので、クラウドのセッションの着手・終わりを知らせられない（${message.slice(0, 200)}）`);
      }
      repos[repo] = r;
      log(message);
      continue;
    }
    for (const rec of recs) {
      let st = sessions[rec.session];
      const firedMs = Date.parse(rec.fired_at);
      const pr = pulls.filter((p) => p.head === `implflow/${rec.issue}` && p.created >= firedMs).sort((a, b) => b.created - a.created)[0];
      const obs = { running: running.has(rec.issue), failed: failed.has(rec.issue), pr: pr?.number ?? null };
      if (obs.failed && (st.failedBefore === null || st.failedBefore === undefined)) {
        try {
          st = { ...st, failedBefore: await failedLabeledBefore(repo, rec.issue, firedMs) };
        } catch (e) {
          log(`${(e as Error).message}（#${rec.issue} は次の見回りで判定します）`);
          continue;
        }
      }
      const r = judge(rec, st, obs, nowMs, cfg);
      sessions[rec.session] = r.state;
      notes.push(...r.notes);
    }
  }
  return { state: { sessions, repos }, notes };
}

// 入力を用意し、始める関数（once なら 1 回だけ見回る関数）を返す
export function prepareGithub({ bin, projectDir, cfg }: { bin: string; projectDir: string; cfg: WatchConfig }): {
  start: () => void;
  once: () => Promise<void>;
} {
  const STATE_FILE = join(projectDir, "cloud-github-state.json");
  const SESSIONS_FILE = join(projectDir, "cloud-sessions.jsonl");
  const PENDING_FILE = join(projectDir, "cloud-notice-pending");

  // 見回り 1 回。失敗は投げる（状態を書かない）
  async function tick(): Promise<void> {
    const firstRun = !existsSync(STATE_FILE);
    const before = firstRun ? "" : readFileSync(STATE_FILE, "utf8");
    let state: GithubState = { sessions: {}, repos: {} };
    if (!firstRun) {
      try {
        // 形は確かめない（このファイルはこの常駐だけが書く）
        state = JSON.parse(before) as GithubState;
      } catch {
        throw new Error(`${STATE_FILE} を JSON として読めません（直すか消すと、次の見回りから読み直します）`);
      }
    }
    const result = await poll({ records: readSessions(SESSIONS_FILE), state, nowMs: Date.now(), cfg });
    let notes = result.notes;
    if (firstRun && notes.length > 0) {
      log(`初めての起動なので、いまの状態を控えるだけで知らせません: ${notes.join(" / ")}`);
      notes = [];
    }
    if (notes.length > 0) {
      for (const n of notes) log(n);
      const code = await runCloudNotice(bin, projectDir, capNotes(notes));
      if (code !== 0 && code !== 1) throw new Error(`cloud-notice が失敗しました（${code}）。次の見回りで知らせを作り直します`);
    } else if (existsSync(PENDING_FILE)) {
      // coordinator に送れずに残った知らせを送り直させる
      await runCloudNotice(bin, projectDir, []);
    }
    const after = `${JSON.stringify(result.state)}\n`;
    if (after !== before) writeAtomic(STATE_FILE, after);
  }

  const once = () => tick();
  const start = () => {
    const loop = async () => {
      try {
        await tick();
      } catch (e) {
        log((e as Error).message);
      }
      setTimeout(loop, cfg.POLL_SEC * 1000);
    };
    log(`GitHub のラベルと PR を ${cfg.POLL_SEC} 秒ごとに読みます（見る呼び出しが無い間は読みません）`);
    loop();
  };
  return { start, once };
}
