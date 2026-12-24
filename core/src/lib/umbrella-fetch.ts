// project の umbrella の配下を GitHub から取り直し、<project>/umbrella/status.json に書く。bin/umbrella-status と bin/overview が使う。
// 一覧の mod を props { view: "umbrella" } で開いた pane（/pj:overview が開く）が、このフォルダを監視して描き直す。
// GitHub は読むだけ。木は段ごとに GraphQL で取る（入れ子の 1 回の問い合わせは GitHub の 50 万ノードの上限に当たる）。
import { execFile, type ExecFileOptions } from "node:child_process";
import { readFile, writeFile, mkdir, rename, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildStatus, missingRefs, refsOf, keyOf, bodyFileOf, countsOf, REF_LABEL } from "../umbrella-model.js";
import { CHILD_MAX_BUFFER } from "./child-process.ts";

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
// 本文が指す番号は PR のこともある（「この PR がマージされてから着手する」）。issue(number:) は PR の番号を引けない
const REF_FIELDS = `__typename ... on Issue{ number title state url repository{ nameWithOwner } }
  ... on PullRequest{ number title state url isDraft repository{ nameWithOwner } }`;

// gh を呼んで stdout を返す。失敗したら、出せた stdout を持った誤りを投げる（テストで差し替える）
export type Gh = (args: string[]) => Promise<string>;
type CommandError = Error & { stdout: string };
type ItemRef = { repo: string; number: number };
type GraphQLError = { type?: string; path?: (string | number)[]; message: string };
// 引けなかった参照。from: 参照している issue の鍵、kind: REF_LABEL の鍵、key: 引けなかった番号（分からなければ null）
type Unresolved = { from: string | null; kind: string; key: string | null; reason: string };
type Bodies = Record<string, string>;
// buildStatus の結果。collect は根（umbrella）が引けなければ投げるので、nodes の先頭はいつも根で、root は null にならない
type BuiltStatus = Omit<ReturnType<typeof buildStatus>, "root" | "issues"> & { root: string; issues: Record<string, { title: string }> };
// status.json の中身。buildStatus の結果に、取り切れなかったものを足す
export type UmbrellaStatus = BuiltStatus & {
  truncated: string[];
  unresolved: Unresolved[];
};

// tsc は umbrella-model.js の引数の既定値（[]）から outside・branches を never[] と読むので、渡す形と返す形を書く
const buildStatusOf = buildStatus as (input: {
  umbrella: string;
  projectRepo: string;
  nodes: unknown[];
  outside: unknown[];
  openPrs: unknown[];
  branches: string[];
  fetchedAt: string;
}) => BuiltStatus;

function run(cmd: string, args: string[], opts: ExecFileOptions = {}): Promise<string> {
  return new Promise((ok, ng) => {
    execFile(cmd, args, { maxBuffer: CHILD_MAX_BUFFER, ...opts, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) ng(Object.assign(new Error(`${cmd} ${args[0] ?? ""} ${args[1] ?? ""} が失敗しました: ${(stderr || err.message).trim().slice(0, 500)}`), { stdout }));
      else ok(stdout);
    });
  });
}

const alias = (items: ItemRef[], field: string, fields: string) => items.map((k, i) => {
  const [owner, name] = k.repo.split("/");
  return `a${i}: repository(owner:${JSON.stringify(owner)}, name:${JSON.stringify(name)}){ ${field}(number:${k.number}){ ${fields} } }`;
}).join("\n");

// 特定の番号だけが引けない誤りか。無い・消された・移された番号と見えない repo は NOT_FOUND、組織の制限で読めないものは FORBIDDEN で、
// どちらも path の先頭にその番号の別名が入る。回数の上限や問い合わせの誤りは当たらない
const isItemError = (e: GraphQLError) => (e.type === "NOT_FOUND" || e.type === "FORBIDDEN") && /^a\d+$/.test(String(e.path?.[0] ?? ""));

// 引数の番号を CHUNK 件ずつ取る。1 件ごとに { got: 引けなければ null, errors: その番号の誤り } を返す
async function fetchItems(gh: Gh, items: ItemRef[], field: string, fields: string) {
  // got は GraphQL の応答（JSON.parse の結果）
  const out: { got: any; errors: GraphQLError[] }[] = [];
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    let text: string;
    let failure: unknown = null;
    try {
      text = await gh(["api", "graphql", "-f", `query={ ${alias(chunk, field, fields)} }`]);
    } catch (e) {
      // gh は、引けない番号が 1 つでもあると、ほかの番号の data を出したうえで失敗の終了コードを返す
      failure = e;
      text = (e as CommandError).stdout;
    }
    let res;
    try { res = JSON.parse(text); } catch (e) { throw failure ?? e; }
    const errors: GraphQLError[] = res.errors ?? [];
    if (!res.data || !errors.every(isItemError) || (failure && !errors.length)) {
      throw failure ?? new Error(`GraphQL の誤り: ${JSON.stringify(res.errors ?? res).slice(0, 500)}`);
    }
    chunk.forEach((_k, j) => out.push({ got: res.data[`a${j}`]?.[field] ?? null, errors: errors.filter((e) => e.path?.[0] === `a${j}`) }));
  }
  return out;
}
const reasonOf = (errors: GraphQLError[]) => errors[0]?.message ?? "GitHub が理由を返していません";

// r は GraphQL の応答の issue か PR
const shapeRef = (r: any) => ({
  repo: r.repository.nameWithOwner, number: r.number, title: r.title, state: r.state, url: r.url,
  ...(r.__typename === "PullRequest" ? { pr: true, draft: r.isDraft } : {}),
});

// umbrella の木と、着手中の判定の材料を集めて status の形にする。gh と branches は呼び出し側が渡す（テストで差し替える）
export async function collect({ umbrella, projectRepo, gh, branches = [], now = () => new Date().toISOString() }: {
  umbrella: string;
  projectRepo: string;
  gh: Gh;
  branches?: string[];
  now?: () => string;
}): Promise<{ status: UmbrellaStatus; bodies: Bodies }> {
  const m = umbrella.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/);
  if (!m) throw new Error(`umbrella（${umbrella}）を読めません（owner/repo#番号 の形で書きます）`);
  // 中身は umbrella-model.js の buildStatus の nodes の形
  const nodes: unknown[] = [];
  const bodies: Bodies = {};
  const seen = new Set<string>();
  let level: (ItemRef & { parent: string | null })[] = [{ repo: m[1], number: Number(m[2]), parent: null }];
  const truncated: string[] = [];
  const unresolved: Unresolved[] = [];
  for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
    const items = await fetchItems(gh, level, "issue", FIELDS);
    const next: typeof level = [];
    items.forEach(({ got: it, errors }, i) => {
      if (!it) {
        if (depth === 0) throw new Error(`${umbrella} がありません（${reasonOf(errors)}）`);
        unresolved.push({ from: level[i].parent, kind: "child", key: keyOf(level[i].repo, level[i].number), reason: reasonOf(errors) });
        return;
      }
      const repo: string = it.repository.nameWithOwner, key = keyOf(repo, it.number);
      if (seen.has(key)) return;
      seen.add(key);
      // issue は引けたが、その子や依存の先が読めない。nodes の中が null になり、番号は分からない
      for (const e of errors) unresolved.push({ from: key, kind: e.path?.[2] === "subIssues" ? "child" : e.path?.[2] === "blockedBy" ? "github" : "other", key: null, reason: e.message });
      const kids: ItemRef[] = it.subIssues.nodes.filter(Boolean).map((c: any) => ({ repo: c.repository.nameWithOwner, number: c.number }));
      if (it.subIssues.totalCount > it.subIssues.nodes.length) truncated.push(key);
      bodies[key] = it.body ?? "";
      nodes.push({
        repo, number: it.number, title: it.title, state: it.state, stateReason: it.stateReason, url: it.url, body: it.body ?? "",
        parent: level[i].parent, depth, children: depth < MAX_DEPTH ? kids.map((c) => keyOf(c.repo, c.number)) : [],
        assignees: it.assignees.nodes.map((a: any) => a.login), labels: it.labels.nodes.map((l: any) => ({ name: l.name, color: l.color })),
        closingPrs: it.closedByPullRequestsReferences.nodes.filter(Boolean).map((p: any) => ({ number: p.number, state: p.state, url: p.url })),
        blockedBy: it.blockedBy.nodes.filter(Boolean).map(shapeRef),
      });
      if (depth < MAX_DEPTH) for (const c of kids) next.push({ ...c, parent: key });
    });
    level = next;
  }
  // 本文の節が指す、木の外の issue と PR の題名と状態
  const missing: ItemRef[] = missingRefs(nodes), outside: ReturnType<typeof shapeRef>[] = [];
  (await fetchItems(gh, missing, "issueOrPullRequest", REF_FIELDS)).forEach(({ got, errors }, i) => {
    if (got) { outside.push(shapeRef(got)); return; }
    const key = keyOf(missing[i].repo, missing[i].number);
    for (const r of refsOf(nodes, key)) unresolved.push({ ...r, key, reason: reasonOf(errors) });
  });
  const openPrs = JSON.parse(await gh(["pr", "list", "-R", projectRepo, "--state", "open", "--limit", "200", "--json", "number,title,headRefName"]));
  // buildStatus は本文から依存を読むだけで、status には本文を入れない（本文は write が issue ごとのファイルに書く）
  const status = { ...buildStatusOf({ umbrella, projectRepo, nodes, outside, openPrs, branches, fetchedAt: now() }), truncated, unresolved };
  return { status, bodies };
}

// status.json は書き終えてから置き換える（pane が書きかけを読まないように）。本文は詳細を開いたときだけ読むので、
// issue ごとのファイルに分ける（#7663 の木で本文が計 190 万字あり、status.json に入れると開くたびに全部を解析することになる）
export async function write(projectDir: string, { status, bodies }: { status: unknown; bodies: Bodies }): Promise<void> {
  const dir = join(projectDir, "umbrella"), bodyDir = join(dir, "bodies");
  await mkdir(bodyDir, { recursive: true });
  const keep = new Set<string>();
  for (const [key, body] of Object.entries(bodies)) {
    const file: string = bodyFileOf(key);
    keep.add(file);
    await writeFile(join(bodyDir, file), body);
  }
  // 木から外れた issue の写しは残さない
  for (const f of await readdir(bodyDir)) if (!keep.has(f)) await rm(join(bodyDir, f), { force: true });
  const tmp = join(dir, `.status.json.${process.pid}`);
  await writeFile(tmp, JSON.stringify(status));
  await rename(tmp, join(dir, "status.json"));
}

// project.json の umbrella を取り直して書き、結果の行を stdout に出す。projectDir は絶対パス。
// 取り直せなければ（umbrella の未登録を含む）、理由を message に持つ誤りを投げ、umbrella/ には触れない
export async function refetchUmbrellaStatus(projectDir: string): Promise<void> {
  const config = JSON.parse(await readFile(join(projectDir, "project.json"), "utf8"));
  if (!config.umbrella) throw new Error("umbrella が登録されていません（/pj:umbrella で登録します）");
  // project は <repo>/.local/<置き場>/<name> に置かれる（bin/open。置き場は _lib.sh の data_dir_of）
  const repoRoot = resolve(projectDir, "../../..");
  const projectRepo = (await run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: repoRoot })).trim();
  const branches = (await run("git", ["-C", repoRoot, "for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n").filter(Boolean);
  const gh: Gh = (args) => run("gh", args, { cwd: repoRoot });
  const result = await collect({ umbrella: config.umbrella, projectRepo, gh, branches });
  await write(projectDir, result);
  const c = countsOf(result.status);
  const root = result.status.issues[result.status.root];
  console.log(`${config.umbrella}「${root.title}」: 完了 ${c.done}・着手中 ${c.active}・未着手 ${c.todo}（うち待ち ${c.waiting}）/ ${c.total} 件`);
  if (result.status.truncated.length) console.log(`子が ${SUBISSUE_PAGE} 件を超えて一部を取れていない issue: ${result.status.truncated.join(", ")}`);
  for (const u of result.status.unresolved) console.log(`引けない参照: ${u.from} の ${REF_LABEL[u.kind as keyof typeof REF_LABEL]} → ${u.key ?? "（番号は不明）"}（${u.reason}）`);
  console.log(`書き出し: ${join(projectDir, "umbrella", "status.json")}`);
}
