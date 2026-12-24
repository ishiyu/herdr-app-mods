// umbrella（project の作業をまとめる親 issue）の配下の進み具合を組み立てる純粋な関数。
// lib/umbrella-fetch.ts（bun）が GitHub から取った木を status.json に組み、一覧の mod（QuickJS）が
// それを読んで「一覧」と「依存の図」を描く。両方から import するので、node と herdr のどちらの API にも触れない。
// 型は JSDoc で書く（mod の QuickJS が読むので TS にしない）。次の行の指示で、core/tsconfig.json の include に入れた
// このファイルの中身も、tsc が型の通りかを確かめる
// @ts-check

/** @typedef {{ number: number, state: string, url: string }} ClosingPr */
/** @typedef {{ name: string, color: string }} Label */
/** @typedef {{ repo: string, number: number, title: string, state: string, url: string }} IssueRef */
/**
 * 本文が指す、木の外の issue と PR。PR は state に MERGED もある
 * @typedef {IssueRef & { pr?: boolean, draft?: boolean }} OutsideRef
 */
/** @typedef {{ number: number, title: string, headRefName: string }} OpenPr */
/**
 * GitHub から段ごとに取った木の 1 件。parent と children は鍵。省略できる項目は、buildStatus が既定値（null か空の配列）で読む
 * @typedef {{ repo: string, number: number, title: string, state: string, stateReason?: string | null, url: string, body?: string,
 *   parent?: string | null, depth: number, children?: string[], assignees?: string[], labels?: Label[],
 *   closingPrs?: ClosingPr[], blockedBy?: IssueRef[] }} TreeNode
 */
/** @typedef {"done" | "active" | "todo"} Progress */
/** @typedef {{ key: string, source: "github" | "body" | "depends" }} BlockedByRef */
/**
 * status.issues の値。木の issue（inTree: true）と、木の外の issue・PR の両方。木の外のものは stateReason 以下の木の項目と
 * blockedBy 以下の判定の結果を持たない
 * @typedef {{ key: string, repo: string, number: number, title: string, state: string, url: string, inTree: boolean, children: string[],
 *   stateReason?: string | null, parent?: string | null, depth?: number, assignees?: string[], labels?: Label[], closingPrs?: ClosingPr[],
 *   pr?: boolean, draft?: boolean,
 *   blockedBy?: BlockedByRef[], stackedOn?: string[], active?: string[], progress?: Progress }} StatusIssue
 */
/**
 * status.json の中身（buildStatus の返す形）。root は nodes が空なら null
 * @typedef {{ version: 1, umbrella: string, projectRepo: string, fetchedAt: string, root: string | null,
 *   issues: Record<string, StatusIssue> }} Status
 */
/** @typedef {{ blocked: number[], stacked: number[], depends: number[] }} Refs */
/** @typedef {{ total: number, done: number, active: number, todo: number, waiting: number }} Counts */

// issue を repo をまたいで見分ける鍵
/**
 * @param {string} repo
 * @param {number} number
 */
export const keyOf = (repo, number) => `${repo}#${number}`;

// 本文の節から依存の番号を読む。番号は本文の issue と同じ repo の番号として扱う（devflow の書き方）。
// - `## Blocked by` / `## Stacked on` の `- #N`（Slice。plugin devflow の perspectives/dependencies.md）
// - `## 依存` の `依存: #N`（機能と一部の Slice）
// コードブロックの中は読まない
/**
 * @param {string | null | undefined} body
 * @returns {Refs}
 */
export function parseRefs(body) {
  /** @type {Refs} */
  const refs = { blocked: [], stacked: [], depends: [] };
  let section = /** @type {keyof Refs | null} */ (null), fenced = false;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const heading = line.match(/^#{1,6}\s+(.*?)\s*$/);
    if (heading) {
      const h = heading[1];
      section = /^Blocked by/i.test(h) ? "blocked" : /^Stacked on/i.test(h) ? "stacked" : /^依存/.test(h) ? "depends" : null;
      continue;
    }
    if (section === "blocked" || section === "stacked") {
      const m = line.match(/^\s*[-*]\s*#(\d+)/);
      if (m) add(refs[section], Number(m[1]));
    } else if (section === "depends") {
      const m = line.match(/^\s*(?:[-*]\s*)?依存\s*[:：]\s*#(\d+)/);
      if (m) add(refs.depends, Number(m[1]));
    }
  }
  return refs;
}
/**
 * @param {number[]} list
 * @param {number} n
 */
function add(list, n) { if (!list.includes(n)) list.push(n); }

// 番号が数字の区切りつきで入っているか（devflow の走査と同じく、#12 が #123 に当たらないように）
/**
 * @param {string | null | undefined} text
 * @param {number} number
 */
export function mentions(text, number) {
  return new RegExp(`(^|[^0-9])${number}([^0-9]|$)`).test(String(text ?? ""));
}

// 開いた issue が着手中か。根拠の文を返す（無ければ空の配列）。devflow の走査の pr-check・branch・close と同じ考え方:
// 閉じる PR が開いている / merged なのに issue が開いている、同じ repo の開いた PR の branch 名か題名に番号がある、
// project を置いた checkout のローカルの branch 名に番号がある
/**
 * @param {{ repo: string, number: number, closingPrs?: ClosingPr[] }} issue
 * @param {{ projectRepo: string, openPrs?: OpenPr[], branches?: string[] }} context
 * @returns {string[]}
 */
export function activeEvidence(issue, { projectRepo, openPrs = [], branches = [] }) {
  /** @type {string[]} */
  const out = [];
  for (const pr of issue.closingPrs ?? []) {
    if (pr.state === "OPEN") out.push(`PR #${pr.number}`);
    else if (pr.state === "MERGED") out.push(`PR #${pr.number} merged（閉じ待ち）`);
  }
  if (issue.repo === projectRepo) {
    for (const pr of openPrs) {
      if (out.includes(`PR #${pr.number}`)) continue;
      if (mentions(pr.headRefName, issue.number) || mentions(pr.title, issue.number)) out.push(`PR #${pr.number}`);
    }
    for (const b of branches) if (mentions(b, issue.number)) out.push(`branch ${b}`);
  }
  return out;
}

// GitHub から取った木（nodes: 段ごとに取った issue の配列。根が先頭）を status.json の形にする
/**
 * @param {{ umbrella: string, projectRepo: string, nodes: TreeNode[], outside?: OutsideRef[], openPrs?: OpenPr[], branches?: string[],
 *   fetchedAt: string }} input
 * @returns {Status}
 */
export function buildStatus({ umbrella, projectRepo, nodes, outside = [], openPrs = [], branches = [], fetchedAt }) {
  /** @type {Record<string, StatusIssue>} */
  const issues = {};
  for (const n of nodes) {
    issues[keyOf(n.repo, n.number)] = {
      key: keyOf(n.repo, n.number), repo: n.repo, number: n.number, title: n.title, state: n.state,
      stateReason: n.stateReason ?? null, url: n.url, parent: n.parent ?? null, depth: n.depth,
      children: n.children ?? [], assignees: n.assignees ?? [], labels: n.labels ?? [], inTree: true,
      closingPrs: n.closingPrs ?? [],
    };
  }
  for (const o of outside) {
    const k = keyOf(o.repo, o.number);
    if (!issues[k]) issues[k] = { key: k, repo: o.repo, number: o.number, title: o.title, state: o.state, url: o.url, inTree: false, children: [], ...(o.pr ? { pr: true, draft: o.draft } : {}) };
  }
  // GitHub の依存関係の先は、木の外でも題名と状態を持っているので登録する
  for (const n of nodes) {
    for (const b of n.blockedBy ?? []) {
      const k = keyOf(b.repo, b.number);
      if (!issues[k]) issues[k] = { key: k, repo: b.repo, number: b.number, title: b.title, state: b.state, url: b.url, inTree: false, children: [] };
    }
  }
  for (const n of nodes) {
    const it = issues[keyOf(n.repo, n.number)];
    const refs = parseRefs(n.body);
    /** @type {BlockedByRef[]} */
    const blockedBy = [];
    /**
     * @param {string} k
     * @param {BlockedByRef["source"]} source
     */
    const push = (k, source) => { if (k !== it.key && !blockedBy.some((b) => b.key === k)) blockedBy.push({ key: k, source }); };
    for (const b of n.blockedBy ?? []) push(keyOf(b.repo, b.number), "github");
    for (const num of refs.blocked) push(keyOf(n.repo, num), "body");
    for (const num of refs.depends) push(keyOf(n.repo, num), "depends");
    it.blockedBy = blockedBy;
    it.stackedOn = refs.stacked.map((num) => keyOf(n.repo, num)).filter((k) => k !== it.key);
    it.active = n.state === "OPEN" ? activeEvidence(n, { projectRepo, openPrs, branches }) : [];
    it.progress = n.state !== "OPEN" ? "done" : it.active.length ? "active" : "todo";
  }
  return { version: 1, umbrella, projectRepo, fetchedAt, root: nodes.length ? keyOf(nodes[0].repo, nodes[0].number) : null, issues };
}

// 本文や依存が指す番号のうち、木にも GitHub の依存関係の先にも無いもの（別に取る）
/**
 * @param {TreeNode[]} nodes
 * @returns {{ repo: string, number: number }[]}
 */
export function missingRefs(nodes) {
  const known = new Set(nodes.map((n) => keyOf(n.repo, n.number)));
  for (const n of nodes) for (const b of n.blockedBy ?? []) known.add(keyOf(b.repo, b.number));
  /** @type {{ repo: string, number: number }[]} */
  const out = [];
  for (const n of nodes) {
    const r = parseRefs(n.body);
    for (const num of [...r.blocked, ...r.stacked, ...r.depends]) {
      const k = keyOf(n.repo, num);
      if (!known.has(k)) { known.add(k); out.push({ repo: n.repo, number: num }); }
    }
  }
  return out;
}

// 本文のどの issue のどの節が key を指しているか。kind は REF_LABEL の鍵
/**
 * @param {TreeNode[]} nodes
 * @param {string} key
 * @returns {{ from: string, kind: string }[]}
 */
export function refsOf(nodes, key) {
  return nodes.flatMap((n) => Object.entries(parseRefs(n.body))
    .filter(([, nums]) => nums.some((num) => keyOf(n.repo, num) === key))
    .map(([kind]) => ({ from: keyOf(n.repo, n.number), kind })));
}

// 引けなかった参照（status.unresolved）の種類の名前
export const REF_LABEL = { blocked: "Blocked by", stacked: "Stacked on", depends: "依存", child: "子", github: "GitHub の依存関係", other: "閉じる PR など" };

// ---- 表示のための集計（mod が使う） ----

// 開いた待ち先（Blocked by）があるか
/**
 * @param {Status} status
 * @param {StatusIssue} it
 * @returns {BlockedByRef[]}
 */
export const waitingOn = (status, it) => (it.blockedBy ?? []).filter((b) => status.issues[b.key]?.state === "OPEN");

// 子の無い issue（根を除く）を数える。親と子を二重に数えないため
/**
 * @param {Status} status
 * @param {string | null} key
 * @returns {StatusIssue[]}
 */
export function leavesUnder(status, key) {
  // key が null（根の無い status）なら undefined を引いて空を返す
  const it = status.issues[/** @type {string} */ (key)];
  if (!it) return [];
  if (!it.children.length) return key === status.root ? [] : [it];
  return it.children.flatMap((k) => leavesUnder(status, k));
}

/**
 * @param {Status} status
 * @param {string | null} [key]
 * @returns {Counts}
 */
export function countsOf(status, key = status.root) {
  const leaves = leavesUnder(status, key);
  const c = { total: leaves.length, done: 0, active: 0, todo: 0, waiting: 0 };
  for (const it of leaves) {
    // leavesUnder は木の issue だけを返し、木の issue には buildStatus が必ず progress を入れる
    c[/** @type {Progress} */ (it.progress)] += 1;
    if (it.progress !== "done" && waitingOn(status, it).length) c.waiting += 1;
  }
  return c;
}

// 「一覧」の帯。根の子のうち子を持つものは帯にし、その下の子の無い issue をカードにする。子の無い直下の子は「直下の issue」の帯にまとめる
/** @param {Status} status */
export function bandsOf(status) {
  // root が null なら undefined を引いて空を返す
  const root = status.issues[/** @type {string} */ (status.root)];
  if (!root) return [];
  const bands = [], loose = [];
  for (const k of root.children) {
    const it = status.issues[k];
    if (!it) continue;
    if (it.children.length) bands.push({ key: k, issue: it, items: leavesUnder(status, k), counts: countsOf(status, k) });
    else loose.push(it);
  }
  if (loose.length) {
    const c = { total: loose.length, done: 0, active: 0, todo: 0, waiting: 0 };
    for (const it of loose) { c[/** @type {Progress} */ (it.progress)] += 1; if (it.progress !== "done" && waitingOn(status, it).length) c.waiting += 1; }
    bands.push({ key: null, issue: null, items: loose, counts: c });
  }
  return bands;
}

// ---- 依存の図の配置 ----

// カードは 3 行（番号と状態・題名・親）
export const CARD_W = 250, CARD_H = 76, GAP_X = 90, GAP_Y = 18, PAD = 20;

// 依存の図。未完了の issue どうしの依存（待ち: 待ち先 → 待つ側、積む: 積む先 → 積む側）だけを辺にし、
// 辺のある issue を左から右へ段に並べる。段は開いた待ち先・積む先を辿った最長の段数。
// 段の中は、つながる前の段の位置の平均で並べ替える（交差を減らす簡単な方法）。辺の無い未完了の issue は isolated に返す
/** @param {Status} status */
export function graphOf(status) {
  const open = Object.values(status.issues).filter((it) => it.state === "OPEN" && it.key !== status.root && (it.inTree || it.blockedBy));
  /** @param {string} k */
  const isOpen = (k) => status.issues[k]?.state === "OPEN" && k !== status.root;
  const edges = [];
  for (const it of open) {
    for (const b of it.blockedBy ?? []) if (isOpen(b.key)) edges.push({ from: b.key, to: it.key, kind: b.source === "depends" ? "depends" : "blocked" });
    for (const s of it.stackedOn ?? []) if (isOpen(s)) edges.push({ from: s, to: it.key, kind: "stacked" });
  }
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const keys = [...linked];
  // Map の get は、どれも直前までに set した鍵（keys と edges の端、has で確かめた鍵）だけを引く
  const preds = /** @type {Map<string, string[]>} */ (new Map(keys.map((k) => [k, []])));
  for (const e of edges) /** @type {string[]} */ (preds.get(e.to)).push(e.from);
  // 最長の段数。循環（本文の書き違い）があっても止まるよう、辿っている途中の鍵は 0 段とみなす
  const level = /** @type {Map<string, number>} */ (new Map()), visiting = /** @type {Set<string>} */ (new Set());
  /**
   * @param {string} k
   * @returns {number}
   */
  const levelOf = (k) => {
    if (level.has(k)) return /** @type {number} */ (level.get(k));
    if (visiting.has(k)) return 0;
    visiting.add(k);
    const l = /** @type {string[]} */ (preds.get(k)).length ? Math.max(.../** @type {string[]} */ (preds.get(k)).map(levelOf)) + 1 : 0;
    visiting.delete(k);
    level.set(k, l);
    return l;
  };
  keys.forEach(levelOf);
  const columns = /** @type {string[][]} */ ([]);
  for (const k of keys.sort((a, b) => status.issues[a].number - status.issues[b].number)) (columns[/** @type {number} */ (level.get(k))] ??= []).push(k);
  const row = /** @type {Map<string, number>} */ (new Map());
  columns.forEach((col, ci) => {
    if (ci > 0) {
      /** @param {string} k */
      const center = (k) => { const p = /** @type {string[]} */ (preds.get(k)).filter((x) => row.has(x)); return p.length ? p.reduce((s, x) => s + /** @type {number} */ (row.get(x)), 0) / p.length : Infinity; };
      col.sort((a, b) => center(a) - center(b));
    }
    col.forEach((k, i) => row.set(k, i));
  });
  const nodes = keys.map((k) => ({ key: k, x: PAD + /** @type {number} */ (level.get(k)) * (CARD_W + GAP_X), y: PAD + /** @type {number} */ (row.get(k)) * (CARD_H + GAP_Y) }));
  const at = new Map(nodes.map((n) => [n.key, n]));
  const rows = Math.max(0, ...columns.map((c) => c.length));
  const width = columns.length ? PAD * 2 + columns.length * CARD_W + (columns.length - 1) * GAP_X : 0;
  const height = rows ? PAD * 2 + rows * CARD_H + (rows - 1) * GAP_Y : 0;
  const lines = edges.map((e) => {
    const a = /** @type {{ key: string, x: number, y: number }} */ (at.get(e.from)), b = /** @type {{ key: string, x: number, y: number }} */ (at.get(e.to));
    return { ...e, x1: a.x + CARD_W, y1: a.y + CARD_H / 2, x2: b.x, y2: b.y + CARD_H / 2 };
  });
  const isolated = open.filter((it) => it.inTree && !linked.has(it.key) && !it.children.length)
    .sort((a, b) => a.number - b.number);
  return { nodes, lines, width, height, isolated };
}

// 表示用の番号。project を置いた repo の issue は #N、別の repo は repo 名#N。PR は前に PR を付ける
/**
 * @param {Status} status
 * @param {string} key
 */
export function labelOf(status, key) {
  const it = status.issues[key];
  const [repo, number] = it ? [it.repo, it.number] : key.split("#");
  return `${it?.pr ? "PR " : ""}${repo === status.projectRepo ? "" : repo.split("/")[1]}#${number}`;
}

// 本文の写しのファイル名（<project>/umbrella/bodies/ の下）
/** @param {string} key */
export const bodyFileOf = (key) => `${key.replace(/[/#]/g, "__")}.md`;
