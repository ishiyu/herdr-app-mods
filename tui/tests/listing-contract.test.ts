// TUI と中核の pj ls --json の形の突き合わせ。ほかの TUI のテストは手で組んだ一覧を使うので、pj ls の項目の名前や入れ物が
// 変わっても通ったままになる。ここでは本物の pj ls --json（host の hc だけを偽物にする）が出した一覧を画面に渡して
// 一覧・質問の画面を一通り描き、TUI が読んだ項目のうち一覧に無いものを数える。項目は Proxy で読んだときに記録する
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Chalk } from "chalk";
import { PJ } from "../src/lib/app.ts";
import { Screen, type Listing } from "../src/lib/screen.ts";

const QUESTION = "# t002 の質問: どちらにするか\n\n## 選択肢\n\n### A: 右に置く\n\n### B: 浮かべる\n\n## 推奨\n\nB。理由。\n";
const NOW = Date.parse("2026-12-05T01:00:00Z");

// host.ts の hostTerminals が呼ぶ hc ls --json・hc get <terminal> --json だけに答える偽の hc。terminal が無ければ hc と同じく 3 で終わる
const FAKE_HC = `#!/usr/bin/env bash
case "$1" in
  ls) cat "$FAKE_HC_DIR/ls.json" ;;
  get) if [[ -f "$FAKE_HC_DIR/get-$2.json" ]]; then cat "$FAKE_HC_DIR/get-$2.json"; else exit 3; fi ;;
  *) echo "偽の hc が知らない呼び出しです: $*" >&2; exit 1 ;;
esac
`;

// 報告済み・あなた待ち（質問あり）・作業中・止まった thread を 1 つずつ持つ project
async function makeProject(root: string) {
  const project = join(root, "project");
  const hc = join(root, "hc");
  await mkdir(join(hc, "bin"), { recursive: true });
  await writeFile(join(hc, "bin", "hc"), FAKE_HC);
  await chmod(join(hc, "bin", "hc"), 0o755);
  await mkdir(join(project, "threads"), { recursive: true });
  await writeFile(join(project, "project.json"), JSON.stringify({ name: "demo", coordinator: { terminal: "a0" }, umbrella: "ishiyu/demo#5", umbrellaTitle: "通知を届ける" }));
  const threads = [
    { id: "t001", title: "報告済みの thread", model: "opus", terminal: "a1", state: "idle",
      status: { status: "done", summary: "終わりました", at: "2026-12-05T00:30:00Z", contextTokens: 52300 } },
    { id: "t002", title: "質問のある thread", model: "sonnet", terminal: "a2", state: "idle",
      status: { status: "needs-you", summary: "聞きたい", at: "2026-12-05T00:40:00Z", contextTokens: 1200 }, question: QUESTION },
    { id: "t003", title: "作業中の thread", model: "opus", terminal: "a3", state: "working" },
    { id: "t004", title: "止まった thread", model: null, terminal: "a4", state: null },
  ];
  for (const x of threads) {
    const dir = join(project, "threads", x.id);
    await mkdir(dir);
    await writeFile(join(dir, "thread.json"), JSON.stringify({ id: x.id, title: x.title, model: x.model, terminal: x.terminal, startedAt: "2026-12-05T00:00:00Z" }));
    if (x.status) {
      await writeFile(join(dir, "status.json"), JSON.stringify(x.status));
      await writeFile(join(dir, "report-current"), `${x.status.status} ${x.status.at}\n`);
    }
    if (x.question) await writeFile(join(dir, "question.md"), x.question);
    if (x.state !== null) {
      await writeFile(join(hc, `get-${x.terminal}.json`), JSON.stringify({ address: x.terminal, state: "live", cwd: dir, status: { app: "claude-code", state: x.state } }));
    }
  }
  const live = threads.filter((x) => x.state !== null).map((x) => ({ address: x.terminal, state: "live", cwd: join(project, "threads", x.id) }));
  await writeFile(join(hc, "ls.json"), JSON.stringify({ terminals: live }));
  return { project, hc };
}

// 読んだ項目のうち、値に無いものの道筋（threads[].model など）を missing に足す。同じ値には同じ Proxy を返す（=== で比べる所のため）
function recording<T>(value: T, path: string, missing: Set<string>, cache = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") return value;
  if (cache.has(value)) return cache.get(value) as T;
  const proxy = new Proxy(value, {
    get(target, key, receiver) {
      const got = Reflect.get(target, key, receiver);
      if (typeof key === "symbol") return got;
      if (Array.isArray(target)) return /^\d+$/.test(key) ? recording(got, `${path}[]`, missing, cache) : got;
      // JSON.stringify が探す toJSON は一覧の項目ではない
      if (!(key in target) && key !== "toJSON") missing.add(`${path}.${key}`);
      return recording(got, `${path}.${key}`, missing, cache);
    },
  });
  cache.set(value, proxy);
  return proxy;
}

const key = (over = {}) => ({ upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, pageUp: false, pageDown: false, home: false, end: false, return: false, escape: false, ctrl: false, shift: false, tab: false, backspace: false, delete: false, meta: false, super: false, ...over });

test("本物の pj ls --json の一覧で、TUI が読む項目はすべて一覧にあり、一覧・質問の画面に値が出る", async () => {
  const root = await mkdtemp(join(tmpdir(), "tui-contract-"));
  try {
    const { project, hc } = await makeProject(root);
    const { stdout } = await promisify(execFile)(PJ, ["ls", project, "--json"], {
      env: { ...process.env, PATH: `${join(hc, "bin")}:${process.env.PATH}`, FAKE_HC_DIR: hc },
    });
    const listing: Listing = JSON.parse(stdout);
    // 一覧が 4 つの見出しに分かれていないと、描かない行の項目を確かめられない
    assert.deepEqual(listing.threads.map((x) => `${x.id} ${x.tab} ${x.group}`), [
      "t002 要対応 あなた待ち", "t003 作業中 作業中", "t001 対応完了 報告済み", "t004 対応完了 停止",
    ]);

    const missing = new Set<string>();
    const s = new Screen({ project, chalk: new Chalk({ level: 0 }) });
    s.setListing(recording(listing, "listing", missing));
    const shown: string[] = [];
    const draw = () => shown.push(...s.render(100, 30, NOW).lines);
    // どのタブも、どの行も選んで描く（選んだ行だけ出す項目がある）
    for (const tab of ["1", "2", "3", "4"]) {
      s.key(tab, key(), NOW);
      for (let i = 0; i < s.tabRows().length; i++) {
        draw();
        s.key("j", key(), NOW);
      }
    }
    // 質問の画面と回答欄
    s.key("1", key(), NOW);
    s.key("", key({ return: true }), NOW);
    assert.equal(s.detail?.id, "t002", "質問のある thread で Enter を押すと質問の画面を開く");
    draw();
    s.key("", key({ tab: true }), NOW);
    draw();

    assert.deepEqual([...missing], [], "TUI が読んだのに pj ls --json に無い項目");
    const text = shown.join("\n");
    for (const want of ["ishiyu/demo#5 通知を届ける", "要対応(1)", "対応完了(2)", "報告済みの thread", "opus · 52.3k · 30m", "t002 の質問: どちらにするか",
      "終わりました", "作業中の thread", "止まった thread", "浮かべる"]) {
      assert.ok(text.includes(want), `画面に「${want}」が出ていない:\n${text}`);
    }
  } finally {
    await rm(root, { recursive: true });
  }
});
