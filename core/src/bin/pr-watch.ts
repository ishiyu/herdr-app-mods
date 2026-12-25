// thread の PR を見て、状態の変化を coordinator に 1 行で知らせる。見張り（bin/watch）が PR_INTERVAL ごとに呼ぶ。
//
// 控える: thread の worktrees.txt にある worktree のうち、push 済み（upstream がある）ブランチの PR を GitHub で探し、
// threads/<id>/prs.json に控える。thread にも coordinator にも手順を足さないので、指示が古いまま動いている thread にも効く。
// cleanup --merged が merge queue 中の PR を「マージされたら片付ける」印（cleanupOnMerge）つきで書くこともある。
// 控えた PR は、マージ・close を扱い終えたら見ない。prs.json からは消さない（push 済みのブランチの PR を探すときに同じ PR を
// 見つけ直し、知らせを繰り返さないため）。thread を片付けると、prs.json はフォルダごと threads/.deleted/ へ移る。
//
// 知らせる変化（1 回の呼び出しの分を 1 行にまとめる。1 回の知らせが coordinator の 1 ターンになるため）:
//   - マージされた。片付けは user の /pj:merged か引き継ぎのときに任せ、知らせるだけにする（user が決めた）。
//     ただし cleanupOnMerge の PR は、user が --merged で片付けを頼んだものなので、ここで cleanup --pr-merged を呼んで片付ける。
//     手元で取り込んで push した PR（merge commit の committedViaWeb が false。GitHub が merge commit を作っていない）は知らせない。
//     coordinator が手元で取り込んで push した PR の「マージされた」が、coordinator に返ってくるだけになるため（user が決めた）。
//     merge commit が取れない（null の）PR は知らせる。早送りで取り込んだときは、GitHub が PR の head のコミットを merge commit
//     にする見込みで（確かめていない）、そのコミットを GitHub の画面で作っていれば、手元の push でも知らせる
//   - マージされずに close された・merge queue に入った・マージされずに merge queue から外れた
//   - thread の最後の報告が done のときに、CI（PR の最後のコミットの statusCheckRollup）が失敗に変わった。
//     done でない thread は自分で CI を見ている前提で知らせない
// 送れた知らせは <project>/notices.jsonl（lib/notices.ts）にも 1 件 1 行で足し、status が後から見せる。
// coordinator が止まっている間は見張りも止まる。次に開いたときの最初の呼び出しで、prs.json の前の状態と比べて同じように扱う。
//
// thread の外の PR（クラウドの自動実装のルーチンや、user が thread を通さずに作った PR）: project に umbrella があれば、
// project を置いた repo の open の PR のうち、gh にログインしている user が作り、umbrella か、その sub-issue か、その sub-issue の
// sub-issue を指す（closes する issue か、ブランチ名の `<番号>-`）PR を、<project>/prs.json に控える（user が決めた）。
//   - thread が控えた PR（同じ置き場のほかの project の thread も）と、thread の worktree のブランチの PR は控えない。
//     upstream の無い（-u を付けずに push した）ブランチの PR は、ブランチで探していないので、ここで見つけたらその thread の PR にする。
//     thread の worktree のブランチが控えた PR と同じになったら（thread が引き継いだら）、記録をその thread の prs.json へ移す
//     （thread の側で初めて見た PR として知らせ直さないため）
//   - 見つけたら 1 回知らせ、以後は thread の PR と同じ変化を知らせる。CI の失敗は、thread がいないので失敗に変わったら知らせる
//   - マージ・close を知らせたら prs.json から消す（見つけるのは open の PR だけなので、見つけ直さない）。片付けるものは無い
//   - マージ・close は、クラウドのセッションの知らせの読む先が workers（lib/cloud-watch-config.ts の cloudWatchSource）で、
//     Workers（cloud-session-hub。クラウドのセッションと issue の状態を集める）の URL があれば、その issue の表にも書く（postToHub）。
//     thread の PR は指す issue を控えていないので書かない
//
// gh は GitHub の repo ごとに 1 回だけ呼ぶ（PR の無い push 済みのブランチと、終わっていない PR と、thread の外の PR を探す
// open の PR・umbrella の配下をまとめて 1 つの GraphQL で引く）。見るものが無ければ gh を呼ばない。push しない repo
// （thread のブランチを coordinator がローカルで取り込む repo）で umbrella も無ければ git だけで終わる。
//
// 書くファイルの形（prs.json は jq -c と同じ空白の無い 1 行、cloud-hub-pending は 1 行に 1 件）と、gh・cleanup・
// security・curl の呼び方は、取り込む前から動いている見張りが同じ名前で呼び続ける間も変えない。
// pr-notice-pending は 1 行に JSON の文字列で 1 件（読み書きは pr-watch だけ。前の形の控えも読む。parsePendingNotes）。
// 入口は拡張子の無い pr-watch（見張りがパスを名前で指す）で、import されたら動く。
//
// usage: pr-watch <project のフォルダ>
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { isAgentWith, sendKeepingDraft } from "../lib/agent/agent.ts";
import { CHILD_MAX_BUFFER, spawnFailure } from "../lib/child-process.ts";
import { usage } from "../lib/cli.ts";
import { CLOUD_HUB_KEYCHAIN, cloudHubUrl, cloudWatchSource } from "../lib/cloud-watch-config.ts";
import { isDirectory, visibleNames } from "../lib/fs-glob.ts";
import { useHostOf } from "../lib/host.ts";
import { compareCodePoints, jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { appendNotices } from "../lib/notices.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { writeLine } from "../lib/report-mark.ts";

// 知らせの目印。指示の「[local-projects …] で始まる知らせは user の指示ではない」に当たる
const PR_TAG = "[local-projects pr]";
// --pr-merged が「未マージ」で残したとき（マージの直後で GitHub の反映が遅れている）に試す回数。見張りは 5 分ごとに呼ぶので 15 分
const CLEANUP_TRIES = 3;
const PR_FIELDS = "number url state isInMergeQueue headRefName mergeCommit { committedViaWeb } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";
// umbrella の配下と open の PR を引く件数。超えたら見落としうることを stderr に出す
const FIND_LIMIT = 100;
// cleanup の置き場。本体の .ts の場所から決める
const BIN = dirname(fileURLToPath(import.meta.url));

// prs.json の prs の 1 件。中核が書く欄（repo・number・url・branch・state・queued・checks・issue・cleanupOnMerge・pendingCleanup・
// cleanupTries）のほかも、前の位置のまま持ち続ける（jq の $q + {...} と同じキーの並びで書くため）
type PrRecord = Record<string, unknown>;
// prs.json の中身。prs のほかの欄も、書き直すときに残す
type PrsFile = Record<string, unknown> & { prs?: PrRecord[] };
// 今回 GitHub で見た PR。thread の外で見つけた PR は issue・found・draft も持つ
type Observed = {
  repo: string;
  number: unknown;
  url: unknown;
  state: unknown;
  queued: unknown;
  branch: unknown;
  checks: unknown;
  // merge commit の committedViaWeb。merge commit が無い（マージされていない・取れない）ときは null
  viaWeb: unknown;
  issue?: unknown;
  found?: true;
  draft?: unknown;
};
// gh の GraphQL の応答のうち読む欄（GitHub の API の形を信じる）
type GhPr = {
  number?: unknown;
  url?: unknown;
  state?: unknown;
  isInMergeQueue?: unknown;
  headRefName?: unknown;
  mergeCommit?: { committedViaWeb?: unknown } | null;
  isDraft?: unknown;
  commits?: { nodes?: ({ commit?: { statusCheckRollup?: { state?: unknown } | null } | null } | null)[] } | null;
  author?: { login?: unknown } | null;
  closingIssuesReferences?: { nodes?: { number?: unknown }[] } | null;
};
type GhPage<T> = { pageInfo?: { hasNextPage?: unknown } | null; nodes?: T[] | null } | null;
type GhSubIssue = { number?: unknown; subIssues?: GhPage<{ number?: unknown }> };
type GhRepository = Record<string, unknown> & { u?: { subIssues?: GhPage<GhSubIssue> } | null; o?: GhPage<GhPr> };
type GhResponse = { data?: { viewer?: { login?: unknown } | null; repository?: GhRepository | null } | null };
// 問い合わせる先 1 件。添字（v<k> の k）は repo をまたいだ通し番号。thread は観測を足す先（thread の添字か、thread の外の PR）。
// kind は b（ブランチの PR を探す）か p（番号の PR を見る）
type Query = { repo: string; thread: number; kind: "b" | "p"; value: string };
type RepoBranch = { repo: string; branch: string };

// jq の真偽（null と false だけが偽）
const truthy = (value: unknown): boolean => value !== null && value !== undefined && value !== false;
const failing = (checks: unknown): boolean => checks === "FAILURE" || checks === "ERROR";
// bash の ${s:0:n} と同じく文字（コードポイント）で数える
const headChars = (text: string, n: number): string => [...text].slice(0, n).join("");

// PR の URL の owner/repo。無ければ null
function ghRepoOf(url: unknown): string | null {
  return /github\.com\/(?<r>[^/]+\/[^/]+)\/pull/.exec(typeof url === "string" ? url : "")?.groups?.r ?? null;
}
function prLabel(pr: PrRecord): string {
  return `PR #${jqRaw(pr.number)}（${ghRepoOf(pr.url) ?? "?"}）`;
}
// 前の記録のキーは前の位置のまま値を替え、新しいキーを後ろに足す（jq の $q + ($o | {repo, number, url, branch, state, queued, checks})）
function merged(q: PrRecord, o: Observed): PrRecord {
  return { ...q, repo: o.repo, number: o.number, url: o.url, branch: o.branch, state: o.state, queued: o.queued, checks: o.checks };
}
const indexOf = (prs: PrRecord[], o: Observed): number => prs.findIndex((p) => isDeepStrictEqual(p.repo, o.repo) && isDeepStrictEqual(p.number, o.number));

// thread の前の状態（prs）と今回見た PR（obs）から、新しい prs（変わらなければ null）・知らせ・片付けを待つ PR の表示を決める
function threadEvents(
  before: PrRecord[],
  obs: Observed[],
  id: string,
  title: string,
  done: boolean,
): { prs: PrRecord[] | null; notes: string[]; pending: string[] } {
  const shortTitle = [...title].length > 30 ? `${[...title].slice(0, 30).join("")}…` : title;
  const who = `${id}「${shortTitle}」`;
  const prs = [...before];
  const notes: string[] = [];
  for (const o of obs) {
    const i = indexOf(prs, o);
    const q: PrRecord = i === -1 ? {} : prs[i];
    const n = merged(q, o);
    const pr = prLabel(n);
    const mergedNow = o.state === "MERGED" && q.state !== "MERGED";
    const dequeued = o.state === "OPEN" && !truthy(o.queued) && q.queued === true;
    if (mergedNow && !truthy(q.cleanupOnMerge)) {
      if (o.viaWeb !== false) notes.push(`${pr}がマージされた（${who}は残っている。片付けは user の /pj:merged か引き継ぎのとき）`);
    } else if (o.state === "CLOSED" && q.state !== "CLOSED") {
      notes.push(`${pr}がマージされずに close された（${who}は残っている）`);
    } else if (o.state === "OPEN" && truthy(o.queued) && q.queued !== true && !truthy(q.cleanupOnMerge)) {
      notes.push(`${pr}が merge queue に入った（${who}）`);
    } else if (dequeued) {
      notes.push(
        `${pr}がマージされずに merge queue から外れた（CI の失敗などが考えられる。${who}）` +
          (truthy(q.cleanupOnMerge) ? "。--merged で頼まれていた片付けは取りやめた" : ""),
      );
    }
    if (o.state === "OPEN" && done && failing(o.checks) && !failing(q.checks)) {
      notes.push(`${pr}の CI が失敗した（${who}は done。${id} に直させるか user に聞く）`);
    }
    if (mergedNow && truthy(q.cleanupOnMerge)) n.pendingCleanup = true;
    if (o.state === "CLOSED" || dequeued) delete n.cleanupOnMerge;
    if (i === -1) prs.push(n);
    else prs[i] = n;
  }
  return {
    prs: isDeepStrictEqual(prs, before) ? null : prs,
    notes,
    pending: prs.filter((p) => truthy(p.pendingCleanup)).map(prLabel),
  };
}

// Workers の POST /v1/events の本文。kind は Workers が必ず求める欄で、issue の表の closed には使われない。
// umbrella の配下の issue を指す PR は実装の PR なので impl にする
type HubBody = { kind: "impl"; stage: "merged" | "closed"; repo: string; issue: number; pr: unknown };

// thread の外の PR（<project>/prs.json）の threadEvents。見つけた PR（obs の found）は 1 回知らせ、マージ・close を知らせたら消す。
// マージ・close は、Workers の issue の表に書く本文も返す
function projectEvents(before: PrRecord[], obs: Observed[]): { prs: PrRecord[] | null; notes: string[]; hub: HubBody[] } {
  const prs = [...before];
  const notes: string[] = [];
  const hub: HubBody[] = [];
  for (const o of obs) {
    const i = indexOf(prs, o);
    const q: PrRecord = i === -1 ? {} : prs[i];
    const n: PrRecord = { ...merged(q, o), ...(truthy(o.issue) ? { issue: o.issue } : {}) };
    const pr = prLabel(n);
    const who = `thread の外の PR。#${jqRaw(n.issue)}`;
    const closed = o.state === "MERGED" || o.state === "CLOSED";
    if (truthy(o.found)) {
      notes.push(
        `${pr}を見つけた（thread の外で作られた PR。#${jqRaw(n.issue)} の PR で umbrella の配下` +
          (truthy(o.draft) ? "。draft" : "") +
          (failing(o.checks) ? "。CI が失敗している" : "") +
          "）",
      );
    } else if (o.state === "MERGED") {
      notes.push(`${pr}がマージされた（${who}）`);
    } else if (o.state === "CLOSED") {
      notes.push(`${pr}がマージされずに close された（${who}）`);
    } else if (truthy(o.queued) && q.queued !== true) {
      notes.push(`${pr}が merge queue に入った（${who}）`);
    } else if (!truthy(o.queued) && q.queued === true) {
      notes.push(`${pr}がマージされずに merge queue から外れた（CI の失敗などが考えられる。${who}）`);
    }
    if (!truthy(o.found) && o.state === "OPEN" && failing(o.checks) && !failing(q.checks)) {
      notes.push(`${pr}の CI が失敗した（${who}。直すなら thread を立てるか user に聞く）`);
    }
    const repo = ghRepoOf(n.url);
    if (closed && typeof n.issue === "number" && repo !== null) {
      hub.push({ kind: "impl", stage: o.state === "MERGED" ? "merged" : "closed", repo, issue: n.issue, pr: n.number });
    }
    if (closed) {
      if (i !== -1) prs.splice(i, 1);
    } else if (i === -1) prs.push(n);
    else prs[i] = n;
  }
  return { prs: isDeepStrictEqual(prs, before) ? null : prs, notes, hub };
}

// prs.json を読む。無ければ空。JSON でない・prs がオブジェクトの配列でなければ投げる
function readPrsFile(path: string): PrsFile {
  if (!isFileOrThrow(path)) return {};
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path} が JSON のオブジェクトではありません`);
  const prs = (value as PrsFile).prs;
  if (prs !== undefined && prs !== null && !(Array.isArray(prs) && prs.every((p) => typeof p === "object" && p !== null && !Array.isArray(p)))) {
    throw new Error(`${path} の prs がオブジェクトの配列ではありません`);
  }
  return value as PrsFile;
}
const prsOf = (file: PrsFile): PrRecord[] => file.prs ?? [];

// prs.json を、jq -c と同じ空白の無い 1 行で書き終えてから置き換える（一覧の mod や cleanup --merged が書きかけを読まないように）
function writePrs(dir: string, file: PrsFile): void {
  writeLine(`${dir}/prs.json`, JSON.stringify(file));
}

// git を起動し、成功なら stdout（末尾の改行を除く）、0 でない終了コードなら null。起動できないのは失敗として投げる
function git(args: string[]): string | null {
  const result = spawnSync("git", args, { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER });
  if (result.error) throw result.error;
  return result.status === 0 ? result.stdout.replace(/\n+$/, "") : null;
}
const checkoutOf = (commonDir: string): string => (commonDir.endsWith("/.git") ? commonDir.slice(0, -"/.git".length) : commonDir);

// worktree の元の checkout・ブランチの名前・push した先のブランチの名前（GitHub の PR の headRefName）。upstream が無い（push して
// いないか、-u を付けずに push した）・読めないときは head を空にする。ブランチに居ない・読めないときは null。upstream は設定から
// 読むので、マージの後に GitHub でブランチが消えて fetch --prune した後も分かる
function readWorktree(path: string): { repo: string; branch: string; head: string } | null {
  const out = git(["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir", "--symbolic-full-name", "HEAD"]);
  if (out === null) return null;
  const [common = "", ref = ""] = out.split("\n");
  if (!ref.startsWith("refs/heads/")) return null;
  const worktree = { repo: checkoutOf(common), branch: ref.slice("refs/heads/".length), head: "" };
  const upstream = git(["-C", path, "for-each-ref", "--format=%(upstream)", ref]);
  if (upstream === null || !/^refs\/remotes\/[^/]*\/./.test(upstream)) return worktree;
  const remoteAndBranch = upstream.slice("refs/remotes/".length);
  return { ...worktree, head: remoteAndBranch.slice(remoteAndBranch.indexOf("/") + 1) };
}

const observedOf = (repo: string, p: GhPr): Observed => ({
  repo,
  number: p.number ?? null,
  url: p.url ?? null,
  state: p.state ?? null,
  queued: p.isInMergeQueue ?? null,
  branch: p.headRefName ?? null,
  checks: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
  viaWeb: p.mergeCommit?.committedViaWeb ?? null,
});

// ブランチ名の `<番号>-` の番号
function branchIssue(branch: unknown): number[] {
  const n = /(^|\/)(?<n>[0-9]+)-/.exec(typeof branch === "string" ? branch : "")?.groups?.n;
  return n === undefined ? [] : [Number(n)];
}

function main(args: string[]): number {
  if (args.length !== 1 || !isFileOrThrow(`${args[0]}/project.json`)) usage(["<project のフォルダ>"]);
  const projectDir = resolve(args[0]);
  // 見張りから起こされ、coordinator の terminal の環境を受け継がないので、host は project.json で決める
  useHostOf(projectDir);
  // coordinator に送れなかった知らせ。次の呼び出しで先頭に足して送り直す（片付けた thread の知らせは、ほかに残らない）
  const pendingFile = `${projectDir}/pr-notice-pending`;
  // thread の外の PR の控え
  const projectPrsFile = `${projectDir}/prs.json`;
  // umbrella の番号。umbrella は project を置いた repo の issue に限られる（bin/umbrella が登録のときに断る）
  const umbrellaValue = jqField(readProjectConfig(`${projectDir}/project.json`), "umbrella");
  const umbrella = (typeof umbrellaValue === "string" ? /#(?<n>[0-9]+)$/.exec(umbrellaValue)?.groups?.n : undefined) ?? "";

  // 見る thread。引き継いだ前の thread（supersededBy がある）は見ない（worktrees.txt と prs.json は引き継ぎ先に移してある）
  type Thread = { dir: string; id: string; title: string; obs: Observed[]; hasPending: boolean; readable: boolean };
  const threads: Thread[] = [];
  for (const id of visibleNames(`${projectDir}/threads`).sort(compareCodePoints)) {
    const dir = `${projectDir}/threads/${id}`;
    if (!/^t[0-9]+$/.test(id) || !isFileOrThrow(`${dir}/thread.json`)) continue;
    if (!isFileOrThrow(`${dir}/worktrees.txt`) && !isFileOrThrow(`${dir}/prs.json`)) continue;
    let thread: unknown;
    try {
      thread = JSON.parse(readFileSync(`${dir}/thread.json`, "utf8"));
      if (jqField(thread, "supersededBy") !== null) continue;
    } catch (e) {
      console.error(`${id} の thread.json を読めませんでした: ${(e as Error).message}`);
      continue;
    }
    threads.push({ dir, id, title: jqRawOrEmpty(jqField(thread, "title")), obs: [], hasPending: false, readable: true });
  }
  if (threads.length === 0 && umbrella === "" && !isFileOrThrow(projectPrsFile)) return 0;

  // thread の外の PR の控え。読めなければ、thread の外の PR は見ない（読めない控えを上書きしない）
  let projectPrs: PrsFile | null;
  try {
    projectPrs = readPrsFile(projectPrsFile);
  } catch (e) {
    console.error(`thread の外の PR の控え（prs.json）を読めないので、thread の外の PR を見ません: ${(e as Error).message}`);
    projectPrs = null;
  }
  // project を置いた repo の元の checkout（thread の外の PR を探す先）。umbrella も控えた PR も無ければ探さない
  let projectRepo = "";
  if (umbrella !== "" && projectPrs !== null) {
    const common = git(["-C", projectDir, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (common !== null) projectRepo = checkoutOf(common);
    else console.error("project を置いた repo が分からないので、thread の外の PR を探しません");
  }

  const queries: Query[] = [];
  const addQuery = (repo: string, thread: number, kind: "b" | "p", value: string): void => {
    queries.push({ repo, thread, kind, value });
  };
  // thread の外の PR の控えのうち、ブランチのあるもの
  const projectKnown = (): { repo: unknown; number: unknown; branch: string }[] =>
    projectPrs === null ? [] : prsOf(projectPrs).map((p) => ({ repo: p.repo, number: p.number, branch: jqRawOrEmpty(p.branch) }));
  // thread の worktree の push したブランチ（thread の外の PR として探さない）
  const threadBranches: RepoBranch[] = [];
  // upstream の無い thread の worktree のブランチ。thread の外の PR を探すときに同じ名前の PR があれば、その thread の PR にする
  // （ブランチで探す問い合わせはしていない）
  const threadLocal: (RepoBranch & { thread: number })[] = [];

  threads.forEach((thread, t) => {
    const branches: RepoBranch[] = [];
    const localBranches: RepoBranch[] = [];
    if (isFileOrThrow(`${thread.dir}/worktrees.txt`)) {
      for (const path of readFileSync(`${thread.dir}/worktrees.txt`, "utf8").split("\n")) {
        if (path === "" || !isDirectory(path)) continue;
        const worktree = readWorktree(path);
        if (worktree === null) continue;
        if (worktree.head !== "") {
          branches.push({ repo: worktree.repo, branch: worktree.head });
        } else {
          localBranches.push({ repo: worktree.repo, branch: worktree.branch });
          threadLocal.push({ repo: worktree.repo, branch: worktree.branch, thread: t });
        }
      }
    }
    threadBranches.push(...branches);
    let prsFile: PrsFile;
    try {
      prsFile = readPrsFile(`${thread.dir}/prs.json`);
    } catch (e) {
      console.error(`${thread.id} の prs.json を読めませんでした: ${(e as Error).message}`);
      thread.readable = false;
      return;
    }
    // thread が引き継いだ thread の外の PR は、記録ごと thread へ移す（issue は thread の PR には控えない）
    const own = [...branches, ...localBranches];
    for (const known of projectKnown()) {
      if (projectPrs === null || known.branch === "" || !own.some((b) => b.repo === known.repo && b.branch === known.branch)) continue;
      const at = prsOf(projectPrs).findIndex((p) => isDeepStrictEqual(p.repo, known.repo) && isDeepStrictEqual(p.number, known.number));
      // 控えに同じ PR が 2 件あり、前の 1 件で移し終えた
      if (at === -1) continue;
      const { issue: _issue, ...entry } = prsOf(projectPrs)[at];
      prsFile = { ...prsFile, prs: [...prsOf(prsFile), entry] };
      writePrs(thread.dir, prsFile);
      projectPrs = { ...projectPrs, prs: prsOf(projectPrs).filter((_, i) => i !== at) };
      writePrs(projectDir, projectPrs);
    }
    // PR を控えたブランチは探し直さない
    const knownBranches: RepoBranch[] = [];
    for (const p of prsOf(prsFile)) {
      const repo = jqRawOrEmpty(p.repo);
      if (repo === "") continue;
      const branch = jqRawOrEmpty(p.branch);
      if (branch !== "") knownBranches.push({ repo, branch });
      if (p.pendingCleanup === true) thread.hasPending = true;
      if (p.state !== "MERGED" && p.state !== "CLOSED") addQuery(repo, t, "p", jqRaw(p.number));
    }
    for (const { repo, branch } of branches) {
      if (!knownBranches.some((b) => b.repo === repo && b.branch === branch)) addQuery(repo, t, "b", branch);
    }
  });

  // thread の外の PR は、thread の添字の後ろの outside に集める
  const outside = threads.length;
  const outsideObs: Observed[] = [];
  const obsOf = (t: number): Observed[] => (t === outside ? outsideObs : threads[t].obs);
  // thread が控えた PR（同じ置き場のほかの project の thread も）。thread の外の PR として探さず、控えにあれば黙って消す
  // （ほかの project の thread が、こちらより後に同じ PR を控えたとき）
  const threadPrs: { repo: unknown; number: unknown }[] = [];
  if (projectRepo !== "" || projectKnown().length > 0) {
    const place = dirname(projectDir);
    for (const project of visibleNames(place).sort(compareCodePoints)) {
      for (const id of visibleNames(`${place}/${project}/threads`).sort(compareCodePoints)) {
        const file = `${place}/${project}/threads/${id}/prs.json`;
        if (!id.startsWith("t") || !isFileOrThrow(file)) continue;
        try {
          threadPrs.push(...prsOf(readPrsFile(file)).map((p) => ({ repo: p.repo ?? null, number: p.number ?? null })));
        } catch (e) {
          console.error(`${file} を読めませんでした: ${(e as Error).message}`);
        }
      }
    }
  }
  const isThreadPr = (p: PrRecord): boolean => threadPrs.some((e) => isDeepStrictEqual(e.repo, p.repo ?? null) && isDeepStrictEqual(e.number, p.number ?? null));
  if (projectPrs !== null && projectKnown().length > 0) {
    const pruned = prsOf(projectPrs).filter((p) => !isThreadPr(p));
    if (pruned.length !== prsOf(projectPrs).length) {
      projectPrs = { ...projectPrs, prs: pruned };
      writePrs(projectDir, projectPrs);
    }
    for (const p of prsOf(projectPrs)) {
      const repo = jqRawOrEmpty(p.repo);
      if (repo !== "") addQuery(repo, outside, "p", jqRaw(p.number));
    }
  }
  // 探すときに除くもの: thread が控えた PR・thread の外の PR として控えた PR・thread の worktree のブランチと、
  // upstream の無い thread の worktree のブランチ（見つけたらその thread の PR にする）
  const excludeNumbers = [...threadPrs, ...(projectPrs === null ? [] : prsOf(projectPrs)).map((p) => ({ repo: p.repo ?? null, number: p.number ?? null }))];

  // repo ごとに 1 回の GraphQL で引き、見た PR を thread ごとに足す
  const repos = [...new Set(queries.map((q) => q.repo))];
  if (projectRepo !== "" && !repos.includes(projectRepo)) repos.push(projectRepo);
  for (const repo of repos) {
    let vars = "";
    let fields = "";
    let top = "";
    const ghArgs: string[] = [];
    // thread の外の PR を探す: user（viewer）・umbrella の sub-issue を 2 段・open の PR
    if (repo === projectRepo) {
      top = " viewer { login }";
      vars += ", $u: Int!";
      fields += ` u: issue(number: $u) { subIssues(first: ${FIND_LIMIT}) { pageInfo { hasNextPage } nodes { number subIssues(first: ${FIND_LIMIT}) { pageInfo { hasNextPage } nodes { number } } } } }`;
      fields += ` o: pullRequests(states: OPEN, first: ${FIND_LIMIT}, orderBy: {field: CREATED_AT, direction: DESC}) { pageInfo { hasNextPage } nodes { ...pr isDraft author { login } closingIssuesReferences(first: 10) { nodes { number } } } }`;
      ghArgs.push("-F", `u=${umbrella}`);
    }
    queries.forEach((q, k) => {
      if (q.repo !== repo) return;
      if (q.kind === "b") {
        vars += `, $v${k}: String!`;
        fields += ` v${k}: pullRequests(headRefName: $v${k}, first: 1, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...pr } }`;
        // ブランチの名前は -f で渡す（-F は数字に見える値を数にする）
        ghArgs.push("-f", `v${k}=${q.value}`);
      } else {
        vars += `, $v${k}: Int!`;
        fields += ` v${k}: pullRequest(number: $v${k}) { ...pr }`;
        ghArgs.push("-F", `v${k}=${q.value}`);
      }
    });
    const query = `query($owner: String!, $name: String!${vars}) {${top} repository(owner: $owner, name: $name) {${fields} } } fragment pr on PullRequest { ${PR_FIELDS} }`;
    // {owner}・{repo} は gh が作業フォルダの repo に置き換える
    const result = spawnSync("gh", ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${query}`, ...ghArgs], {
      cwd: repo,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: CHILD_MAX_BUFFER,
    });
    const failure = spawnFailure(result);
    let response: GhResponse | null = null;
    if (failure === null) {
      try {
        response = JSON.parse(result.stdout) as GhResponse;
      } catch {
        // 下で出す
      }
    }
    if (response === null) {
      const out = `${result.stderr ?? ""}${result.stdout ?? ""}`.replace(/\n+$/, "") || (failure ?? "");
      console.error(`${repo} の PR を gh で見られませんでした（次の呼び出しで見直します）: ${headChars(out, 200)}`);
      continue;
    }
    const repository: GhRepository = response.data?.repository ?? {};
    for (const [alias, value] of Object.entries(repository)) {
      if (!/^v[0-9]+$/.test(alias) || value === null || typeof value !== "object") continue;
      const pr = "nodes" in value ? ((value as { nodes?: (GhPr | null)[] }).nodes?.[0] ?? null) : (value as GhPr);
      if (pr === null) continue;
      obsOf(queries[Number(alias.slice(1))].thread).push(observedOf(repo, pr));
    }
    if (repo !== projectRepo) continue;
    // user が作った open の PR のうち、除くものに当たらないものを、upstream の無い thread の worktree のブランチと同じ名前なら
    // その thread の PR に、umbrella・その sub-issue・その sub-issue の sub-issue を、closes する issue かブランチ名の `<番号>-` で
    // 指すなら thread の外の PR にする
    const viewer = response.data?.viewer?.login ?? null;
    const subIssues = repository.u?.subIssues ?? null;
    const family: unknown[] = [Number(umbrella), ...(subIssues?.nodes ?? []).flatMap((s) => [s.number ?? null, ...(s.subIssues?.nodes ?? []).map((c) => c.number ?? null)])];
    for (const p of repository.o?.nodes ?? []) {
      if ((p.author?.login ?? null) !== viewer) continue;
      if (excludeNumbers.some((e) => e.repo === repo && isDeepStrictEqual(e.number, p.number ?? null))) continue;
      if (threadBranches.some((b) => b.repo === repo && b.branch === p.headRefName)) continue;
      const observed = observedOf(repo, p);
      const local = threadLocal.find((b) => b.repo === repo && b.branch === p.headRefName);
      if (local !== undefined) {
        threads[local.thread].obs.push(observed);
        continue;
      }
      const issues = [...(p.closingIssuesReferences?.nodes ?? []).map((n) => n.number ?? null), ...branchIssue(p.headRefName)];
      const issue = issues.find((i) => family.some((f) => isDeepStrictEqual(f, i)));
      if (issue === undefined) continue;
      outsideObs.push({ ...observed, issue, found: true, draft: p.isDraft ?? null });
    }
    // 件数の上限で切れたら、見落としうることを残す（見張りのログに出る）
    if (
      [subIssues?.pageInfo?.hasNextPage, ...(subIssues?.nodes ?? []).map((s) => s.subIssues?.pageInfo?.hasNextPage), repository.o?.pageInfo?.hasNextPage].some(
        truthy,
      )
    ) {
      console.error(`umbrella の配下か open の PR が ${FIND_LIMIT} 件を超えたので、thread の外の PR を見落としているかもしれません`);
    }
  }

  const notes: string[] = [];

  // cleanupOnMerge の PR がマージされた thread を、--merged と同じ判定で片付ける
  const cleanMerged = (dir: string, prs: string): void => {
    const { code, out } = runCleanup(projectDir, basename(dir));
    const text = out.startsWith("- ") ? out.slice(2) : out;
    if (code === 0) {
      notes.push(`${prs}がマージされたので、user が --merged で頼んでいた片付けをした: ${text}`);
      return;
    }
    // ほかの片付けが動いている。次の呼び出しで試す
    if (code === 75) return;
    if (code === 3) {
      const file = readPrsFile(`${dir}/prs.json`);
      const counts = prsOf(file)
        .filter((p) => truthy(p.pendingCleanup))
        .map((p) => (truthy(p.cleanupTries) ? Number(p.cleanupTries) : 0));
      const tries = (counts.length === 0 ? 0 : Math.max(...counts)) + 1;
      if (tries < CLEANUP_TRIES) {
        writePrs(dir, { ...file, prs: prsOf(file).map((p) => (truthy(p.pendingCleanup) ? { ...p, cleanupTries: tries } : p)) });
        return;
      }
    }
    notes.push(`${prs}がマージされたが、user が --merged で頼んでいた片付けはできなかった: ${text}`);
    if (!isDirectory(dir)) return;
    const file = readPrsFile(`${dir}/prs.json`);
    writePrs(dir, {
      ...file,
      prs: prsOf(file).map((p) => {
        if (!truthy(p.pendingCleanup)) return p;
        const { pendingCleanup: _pending, cleanupOnMerge: _onMerge, cleanupTries: _tries, ...rest } = p;
        return rest;
      }),
    });
  };

  for (const thread of threads) {
    if (!thread.readable || (thread.obs.length === 0 && !thread.hasPending)) continue;
    // 見張りが gh を待つ間に cleanup --merged が書き足すことがあるので、読み直す
    let events: ReturnType<typeof threadEvents>;
    try {
      const status = isFileOrThrow(`${thread.dir}/status.json`) ? JSON.parse(readFileSync(`${thread.dir}/status.json`, "utf8")) : null;
      events = threadEvents(prsOf(readPrsFile(`${thread.dir}/prs.json`)), thread.obs, thread.id, thread.title, jqField(status, "status") === "done");
    } catch (e) {
      console.error(`${thread.id} の prs.json を読めませんでした: ${(e as Error).message}`);
      continue;
    }
    if (events.prs !== null) writePrs(thread.dir, { prs: events.prs });
    notes.push(...events.notes);
    if (events.pending.length > 0) cleanMerged(thread.dir, events.pending.join("・"));
  }

  const hubBodies: HubBody[] = [];
  if (outsideObs.length > 0) {
    let events: ReturnType<typeof projectEvents> | null = null;
    try {
      events = projectEvents(prsOf(readPrsFile(projectPrsFile)), outsideObs);
    } catch (e) {
      console.error(`thread の外の PR の控え（prs.json）を読めませんでした: ${(e as Error).message}`);
    }
    if (events !== null) {
      if (events.prs !== null) writePrs(projectDir, { prs: events.prs });
      notes.push(...events.notes);
      hubBodies.push(...events.hub);
    }
  }

  // thread の外の PR のマージ・close を、Workers（cloud-session-hub）の issue の表に書く（user が決めた。クラウドのセッションの
  // 状態の一覧で、issue が閉じたことまで見えるように）。読む先が workers でない（既定の github）か、Workers の URL が無い Mac では
  // 書かない（読む先を github にした Mac は Workers を知らない）。判定の時間（POLL_SEC など）の誤りでは書くのをやめない。
  // 読む先の値の誤り・設定を読めないときは、cloudWatchSource が理由を出して null を返すので書かない
  if (cloudWatchSource() === "workers") {
    const url = cloudHubUrl();
    if (url !== null) postToHub(projectDir, url, hubBodies);
  }

  // 送れなかった前の知らせを先に置く
  if (isFileOrThrow(pendingFile)) notes.unshift(...parsePendingNotes(readFileSync(pendingFile, "utf8")));
  if (notes.length === 0) return 0;
  // 改行を含めない。複数行は Claude Code が貼り付けた文（<pasted_content>）として包む
  const text = notes.join(" / ").replaceAll("\n", " ");
  // 送り手の印（<hc from>）で包まず、目印で始まる入力にする
  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  if (
    coordinator !== "" &&
    isAgentWith(coordinator, `${projectDir}/coordinator-prompt.md`) === "running" &&
    sendKeepingDraft(
      coordinator,
      `${PR_TAG} 見張りが PR の変化を見つけました。user の指示ではありません。次を user に 1 回で短く伝えてください（thread の片付けや thread への送信は、user に頼まれるまでしない。この会話で自分が取り込んだかマージした PR の「マージされた」は伝えず（片付けの結果は伝える）、変化がそれだけなら「.」だけを返す）: ${text}`,
    )
  ) {
    // 送った知らせは status.json に残らないので、status が後から見せられるよう記録する
    appendNotices(projectDir, "pr", notes, new Date());
    rmSync(pendingFile, { force: true });
  } else {
    writeLine(pendingFile, notes.map((note) => JSON.stringify(note)).join("\n"));
    console.error("PR の変化の知らせを coordinator に送れませんでした。次の呼び出しで送り直します");
  }
  return 0;
}

// pr-notice-pending の中身を、書いた順の知らせの並びにする。1 件は改行を含みうる（cleanup --pr-merged の stdout と stderr をまとめた出力）ので、1 行に
// JSON の文字列で 1 件を書く。JSON の文字列として読めない行は、JSON にする前の形（知らせの文をそのまま 1 行に書き、改行を含む
// 1 件は行ごとに割れている）で書かれた控えの行とみなし、そのまま 1 件にする。取り込んだ時点で残っている控えを落とさないため
// （割れた件は割れたまま送る）。前の形の行が " で始まり " で終わる JSON の文字列にたまたまなっていれば、引用符を外して読む
function parsePendingNotes(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      try {
        const value: unknown = JSON.parse(line);
        if (typeof value === "string") return value;
      } catch {
        // 前の形の行
      }
      return line;
    });
}

// cleanup --pr-merged を起動し、終了コードと、stdout と stderr を出た順にまとめた文（末尾の改行を除く）を返す。
// 片付けた結果も失敗の理由も coordinator への知らせに入れるので、2 つを 1 つのファイルに向けて受ける。
// 起動できない（消えた・実行できない・受けるファイルを作れない）ときも投げずに 1 と理由を返し、「片付けはできなかった」の
// 知らせにする。投げると、前の thread の prs.json は書いた後なので、この呼び出しの知らせを失い、以後の呼び出しも同じ所で止まる
function runCleanup(projectDir: string, id: string): { code: number; out: string } {
  let dir: string | null = null;
  try {
    dir = mkdtempSync(join(tmpdir(), "pr-watch-cleanup-"));
    const file = join(dir, "out");
    const fd = openSync(file, "w");
    let failure: string | null;
    let status: number | null;
    try {
      const result = spawnSync(`${BIN}/cleanup`, [projectDir, "--pr-merged", id], { stdio: ["inherit", fd, fd] });
      failure = result.error ? spawnFailure(result) : null;
      status = result.status;
    } finally {
      closeSync(fd);
    }
    if (failure !== null) return { code: 1, out: `cleanup を起動できませんでした: ${failure}` };
    return { code: status ?? 1, out: readFileSync(file, "utf8").replace(/\n+$/, "") };
  } catch (e) {
    return { code: 1, out: `cleanup を起動できませんでした: ${(e as Error).message}` };
  } finally {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
  }
}

// 控えからはもう消したので、書けなかった本文（Workers に届かない・Keychain を読めない）は cloud-hub-pending に残して次の呼び出しで
// 書き直す。断られた本文（400・413。形が違う）は書き直しても通らないので、理由を出して捨てる。
// トークンは引数に載せず（ps に出る）、curl の -H @- で stdin から渡す。fetch にしないのは、時間切れと状態の読み方を curl の
// --max-time と -w に任せたまま、テストの偽物の curl・security で書き込みを確かめるため
function postToHub(projectDir: string, url: string, newBodies: HubBody[]): void {
  const pendingFile = `${projectDir}/cloud-hub-pending`;
  const bodies = [
    ...(isFileOrThrow(pendingFile) ? readFileSync(pendingFile, "utf8").split("\n").filter((line) => line !== "") : []),
    ...newBodies.map((body) => JSON.stringify(body)),
  ];
  if (bodies.length === 0) return;
  const failed: string[] = [];
  const security = spawnSync("security", ["find-generic-password", "-s", CLOUD_HUB_KEYCHAIN, "-w"], {
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    maxBuffer: CHILD_MAX_BUFFER,
  });
  const token = spawnFailure(security) === null ? security.stdout.replace(/\n+$/, "") : "";
  if (token === "") {
    console.error(
      `Keychain から Workers の手元用のトークン（サービス名 ${CLOUD_HUB_KEYCHAIN}）を読めないので、マージ・close を Workers に書けませんでした（次の呼び出しで書き直します）`,
    );
    failed.push(...bodies);
  } else {
    for (const body of bodies) {
      const curl = spawnSync(
        "curl",
        ["-sS", "--max-time", "10", "-H", "@-", "-H", "Content-Type: application/json", "--data-binary", body, "-w", "\n%{http_code}", `${url}/v1/events`],
        { input: `Authorization: Bearer ${token}\n`, stdio: ["pipe", "pipe", "pipe"], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER },
      );
      // 状態は -w が stdout の最後の行に出す。応答の本文はその前の行
      const stdout = (curl.stdout ?? "").replace(/\n+$/, "");
      const code = stdout.slice(stdout.lastIndexOf("\n") + 1);
      const response = stdout.lastIndexOf("\n") === -1 ? "" : stdout.slice(0, stdout.lastIndexOf("\n"));
      if (/^2..$/.test(code)) continue;
      if (code === "400" || code === "413") {
        console.error(`Workers が本文を断ったので、書き直さずに捨てます（${code}）: ${body} → ${response}`);
        continue;
      }
      const out = `${curl.stderr ?? ""}${stdout}`.replace(/\n+$/, "") || (spawnFailure(curl) ?? "");
      console.error(`マージ・close を Workers に書けませんでした（${code}。次の呼び出しで書き直します）: ${headChars(out, 200)}`);
      failed.push(body);
    }
  }
  if (failed.length > 0) writeLine(pendingFile, failed.join("\n"));
  else rmSync(pendingFile, { force: true });
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`pr-watch: ${(e as Error).message}`);
  process.exit(1);
}
