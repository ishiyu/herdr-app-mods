// bin/umbrella-status の本体。project の umbrella の配下を GitHub から取り、<project>/umbrella/status.json に書く。
// 一覧の mod を props { view: "umbrella" } で開いた pane（/pj-threads:overview が開く）が、このフォルダを監視して描き直す。
// GitHub は読むだけ。木は段ごとに GraphQL で取る（入れ子の 1 回の問い合わせは GitHub の 50 万ノードの上限に当たる）。
import { execFile } from "node:child_process";
import { readFile, writeFile, mkdir, rename, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildStatus, missingRefs, keyOf, bodyFileOf, countsOf } from "../umbrella-model.js";

// devflow の走査（scan.sh）の既定の深さと同じ
const MAX_DEPTH = 3;
// 1 回の問い合わせに並べる issue の数。本文が大きいので控えめにする
const CHUNK = 40;
const SUBISSUE_PAGE = 50;

const FIELDS = `number title state stateReason url body repository{ nameWithOwner }
  assignees(first:5){ nodes{ login } } labels(first:10){ nodes{ name color } }
  blockedBy(first:20){ nodes{ number title state url repository{ nameWithOwner } } }
  closedByPullRequestsReferences(first:5, includeClosedPrs:true){ nodes{ number state url } }
  subIssues(first:${SUBISSUE_PAGE}){ totalCount nodes{ number repository{ nameWithOwner } } }`;
const REF_FIELDS = "number title state url repository{ nameWithOwner }";

function run(cmd, args, opts = {}) {
  return new Promise((ok, ng) => {
    execFile(cmd, args, { maxBuffer: 256 << 20, ...opts }, (err, stdout, stderr) => {
      if (err) ng(new Error(`${cmd} ${args[0] ?? ""} ${args[1] ?? ""} が失敗しました: ${(stderr || err.message).trim().slice(0, 500)}`));
      else ok(stdout);
    });
  });
}

const alias = (items, fields) => items.map((k, i) => {
  const [owner, name] = k.repo.split("/");
  return `a${i}: repository(owner:${JSON.stringify(owner)}, name:${JSON.stringify(name)}){ issue(number:${k.number}){ ${fields} } }`;
}).join("\n");

// 引数の issue を CHUNK 件ずつ取る。無い番号（消された・移された）は null
async function fetchIssues(gh, items, fields) {
  const out = [];
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    const res = JSON.parse(await gh(["api", "graphql", "-f", `query={ ${alias(chunk, fields)} }`]));
    // 一部の番号が無いときも data は返る。それ以外の誤りは止める
    const fatal = (res.errors ?? []).filter((e) => e.type !== "NOT_FOUND");
    if (fatal.length || !res.data) throw new Error(`GraphQL の誤り: ${JSON.stringify(res.errors ?? res).slice(0, 500)}`);
    chunk.forEach((_k, j) => out.push(res.data[`a${j}`]?.issue ?? null));
  }
  return out;
}

const shapeRef = (r) => ({ repo: r.repository.nameWithOwner, number: r.number, title: r.title, state: r.state, url: r.url });

// umbrella の木と、着手中の判定の材料を集めて status の形にする。gh と branches は呼び出し側が渡す（テストで差し替える）
export async function collect({ umbrella, projectRepo, gh, branches = [], now = () => new Date().toISOString() }) {
  const m = umbrella.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/);
  if (!m) throw new Error(`umbrella（${umbrella}）を読めません（owner/repo#番号 の形で書きます）`);
  const nodes = [], bodies = {}, seen = new Set();
  let level = [{ repo: m[1], number: Number(m[2]), parent: null }];
  let truncated = [];
  for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
    const got = await fetchIssues(gh, level, FIELDS);
    const next = [];
    got.forEach((it, i) => {
      if (!it) {
        if (depth === 0) throw new Error(`${umbrella} がありません`);
        return;
      }
      const repo = it.repository.nameWithOwner, key = keyOf(repo, it.number);
      if (seen.has(key)) return;
      seen.add(key);
      const kids = it.subIssues.nodes.map((c) => ({ repo: c.repository.nameWithOwner, number: c.number }));
      if (it.subIssues.totalCount > kids.length) truncated.push(key);
      bodies[key] = it.body ?? "";
      nodes.push({
        repo, number: it.number, title: it.title, state: it.state, stateReason: it.stateReason, url: it.url, body: it.body ?? "",
        parent: level[i].parent, depth, children: depth < MAX_DEPTH ? kids.map((c) => keyOf(c.repo, c.number)) : [],
        assignees: it.assignees.nodes.map((a) => a.login), labels: it.labels.nodes.map((l) => ({ name: l.name, color: l.color })),
        closingPrs: it.closedByPullRequestsReferences.nodes.map((p) => ({ number: p.number, state: p.state, url: p.url })),
        blockedBy: it.blockedBy.nodes.map(shapeRef),
      });
      if (depth < MAX_DEPTH) for (const c of kids) next.push({ ...c, parent: key });
    });
    level = next;
  }
  // 本文の節が指す、木の外の issue の題名と状態
  const missing = missingRefs(nodes);
  const outside = missing.length ? (await fetchIssues(gh, missing, REF_FIELDS)).filter(Boolean).map(shapeRef) : [];
  const openPrs = JSON.parse(await gh(["pr", "list", "-R", projectRepo, "--state", "open", "--limit", "200", "--json", "number,title,headRefName"]));
  // buildStatus は本文から依存を読むだけで、status には本文を入れない（本文は write が issue ごとのファイルに書く）
  const status = buildStatus({ umbrella, projectRepo, nodes, outside, openPrs, branches, fetchedAt: now() });
  status.truncated = truncated;
  return { status, bodies };
}

// status.json は書き終えてから置き換える（pane が書きかけを読まないように）。本文は詳細を開いたときだけ読むので、
// issue ごとのファイルに分ける（#7663 の木で本文が計 190 万字あり、status.json に入れると開くたびに全部を解析することになる）
export async function write(projectDir, { status, bodies }) {
  const dir = join(projectDir, "umbrella"), bodyDir = join(dir, "bodies");
  await mkdir(bodyDir, { recursive: true });
  const keep = new Set();
  for (const [key, body] of Object.entries(bodies)) {
    const file = bodyFileOf(key);
    keep.add(file);
    await writeFile(join(bodyDir, file), body);
  }
  // 木から外れた issue の写しは残さない
  for (const f of await readdir(bodyDir)) if (!keep.has(f)) await rm(join(bodyDir, f), { force: true });
  const tmp = join(dir, `.status.json.${process.pid}`);
  await writeFile(tmp, JSON.stringify(status));
  await rename(tmp, join(dir, "status.json"));
}

async function main() {
  const [projectArg] = process.argv.slice(2);
  if (!projectArg) throw new Error("usage: umbrella-status <project のフォルダ>");
  const projectDir = resolve(projectArg);
  const config = JSON.parse(await readFile(join(projectDir, "project.json"), "utf8"));
  if (!config.umbrella) throw new Error("umbrella が登録されていません（/pj-threads:umbrella で登録します）");
  // project は <repo>/.local/hc-projects/<name> に置かれる（bin/open）
  const repoRoot = resolve(projectDir, "../../..");
  const projectRepo = (await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: repoRoot })).trim();
  const branches = (await run("git", ["-C", repoRoot, "for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
  const gh = (args) => run("gh", args, { cwd: repoRoot });
  const result = await collect({ umbrella: config.umbrella, projectRepo, gh, branches });
  await write(projectDir, result);
  const c = countsOf(result.status);
  const root = result.status.issues[result.status.root];
  console.log(`${config.umbrella}「${root.title}」: 完了 ${c.done}・着手中 ${c.active}・未着手 ${c.todo}（うち待ち ${c.waiting}）/ ${c.total} 件`);
  if (result.status.truncated.length) console.log(`子が ${SUBISSUE_PAGE} 件を超えて一部を取れていない issue: ${result.status.truncated.join(", ")}`);
  console.log(`書き出し: ${join(projectDir, "umbrella", "status.json")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e) => { console.error(e.message ?? String(e)); process.exit(1); });
}
