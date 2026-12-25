import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { GROUPS, TABS, currentReportOf, threadIdsOf, threadOf, groupOf, tabOf, tabColorOf, tabCountsOf, tabLabel, summaryOf, signatureOf, unreadThreadIds, rowsOf, contextLabel, umbrellaLabel, rulesOf, POLICY_FILES, policyReposOf, readPolicyText, policyCount, policyLabel, age, hasQuestion, isQuestionPending, questionCount, questionTitleOf, questionLabel, opensDetail, detailKindOf, reportSummaryText, threadsChanged, textKey } from "../src/state.js";

const live = (status) => ({ address: "t7", state: "live", status, cwd: "/p/threads/t001" });
// 報告の印（threads/<id>/report-current）を読んだ形
const marked = (status, at = "2026-11-10T01:00:00Z") => ({ status, at });

test("currentReportOf: bin が書く 1 行を読み、無い・空・書きかけは印なしにする", () => {
  assert.deepEqual(currentReportOf("needs-you 2026-11-10T01:00:00Z\n"), { status: "needs-you", at: "2026-11-10T01:00:00Z" });
  assert.equal(currentReportOf(null), null);
  assert.equal(currentReportOf(""), null);
  assert.equal(currentReportOf("done"), null);
});

test("threadIdsOf: threads/ の直下の t<数字> だけを古い順に。.deleted やほかの名前は外す", () => {
  assert.deepEqual(threadIdsOf(["t010", ".deleted", "t002", "notes.md", "t1x", "t001"]), ["t001", "t002", "t010"]);
  assert.deepEqual(threadIdsOf([]), []);
});

test("threadOf: thread.json が無ければ null（bin/start が書くまでは一覧に出さない）", () => {
  assert.equal(threadOf({ thread: null, status: '{"status":"done"}', question: "# 問い", current: "done 2026-11-10T01:00:00Z" }), null);
});

test("threadOf: 4 つのファイルの中身から一覧が使う値を組む。無いファイルは null のまま", () => {
  assert.deepEqual(
    threadOf({
      thread: '{"id":"t001","title":"題","terminal":"t7"}',
      status: '{"status":"needs-you","at":"2026-11-10T01:00:00Z","summary":"聞きたい"}',
      question: "# 問い\n",
      current: "needs-you 2026-11-10T01:00:00Z\n",
    }),
    {
      id: "t001", title: "題", terminal: "t7",
      report: { status: "needs-you", at: "2026-11-10T01:00:00Z", summary: "聞きたい" },
      question: "# 問い\n",
      current: { status: "needs-you", at: "2026-11-10T01:00:00Z" },
    },
  );
  assert.deepEqual(threadOf({ thread: '{"id":"t002"}', status: null, question: null, current: null }), { id: "t002", report: null, question: null, current: null });
});

// 一覧と pj ls が別々に読み方を書くと、一方だけ直したときにタブの件数がずれても検査が落ちない（#29 のレビュー）。
// my-agents（sidebar）は thread を自分で読まず、pj ls --json の数を出す
test("thread を読む 2 か所（一覧の mod・pj ls）は threadIdsOf と threadOf を使い、読み方を自分で書かない", () => {
  for (const rel of ["../../herdr-mod/src/main.js", "../src/bin/thread-files.ts"]) {
    const text = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(text, /threadIdsOf\(/, `${rel} が threadIdsOf を使っていない`);
    assert.match(text, /threadOf\(\{/, `${rel} が threadOf を使っていない`);
    assert.doesNotMatch(text, /currentReportOf\(/, `${rel} が報告の印を自分で読んでいる`);
  }
});

// 一覧の mod は pj ls を読まずに state.js で判定する。写しを作ると、pj ls を読む terminal の一覧・Tern のプラグインと
// 「質問を準備中」を出す行がずれる
test("質問を準備中を判定する 2 か所（一覧の mod・pj ls）は isQuestionPending を使う", () => {
  for (const rel of ["../../herdr-mod/src/main.js", "../src/bin/pj-ls.ts"]) {
    const text = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(text, /isQuestionPending\(\{ thread, group \}\)/, `${rel} が isQuestionPending を使っていない`);
  }
});

test("groupOf: terminal が無ければ停止", () => {
  assert.equal(groupOf(null), "停止");
});

test("groupOf: 許可待ち・エラーは報告の印より優先する", () => {
  assert.equal(groupOf(live("blocked"), false, marked("done")), "許可待ち");
  assert.equal(groupOf(live("error"), false, marked("done")), "エラー");
});

test("groupOf: 報告の印が残っている working は報告の見出しに入れる", () => {
  // 入力のたびに印は消える（返事だけのターンでは done に付け直す）ので、残っていれば報告の後に続きの作業をしていない。報告したターンで run_in_background の
  // コマンドを起動したまま終えると、ターンを終えても working と出続ける（dot-claude の t037 は done の翌日まで作業中と出た）
  assert.equal(groupOf(live("working"), false, marked("done")), "報告済み");
  assert.equal(groupOf(live("working"), false, marked("needs-you")), "あなた待ち");
  assert.equal(groupOf(live("working"), false, marked("blocked")), "行き詰まり");
  assert.equal(groupOf(live("working"), false, marked("waiting")), "待機中");
  // 印が無ければ（報告の後に入力を受けて動いている・まだ報告していない）作業中
  assert.equal(groupOf(live("working")), "作業中");
});

test("groupOf: 止まっているときは報告の印で分ける", () => {
  assert.equal(groupOf(live("done"), false, marked("needs-you")), "あなた待ち");
  assert.equal(groupOf(live("idle"), false, marked("blocked")), "行き詰まり");
  assert.equal(groupOf(live("done"), false, marked("waiting")), "待機中");
  assert.equal(groupOf(live("idle"), false, marked("done")), "報告済み");
});

test("groupOf: 報告の印が無ければ未報告", () => {
  assert.equal(groupOf(live("done")), "未報告");
  assert.equal(groupOf(live(null)), "未報告");
  assert.equal(groupOf({ address: "t7", state: "live", status: "idle" }), "未報告");
});

test("groupOf: 返す見出しはすべて GROUPS にある", () => {
  const groups = [
    ...[null, live("blocked"), live("error"), live("working"), live("done")].map((terminal) => groupOf(terminal)),
    ...["needs-you", "blocked", "waiting", "done"].map((report) => groupOf(live("idle"), false, marked(report))),
  ];
  for (const group of groups) assert.ok(GROUPS.includes(group));
  assert.equal(new Set(groups).size, GROUPS.length);
});

test("tabOf: 見出しを 4 つのタブに割り当てる", () => {
  assert.deepEqual(Object.fromEntries(GROUPS.map((group) => [group, tabOf(group)])), {
    "許可待ち": "要対応",
    "エラー": "要対応",
    "あなた待ち": "要対応",
    "行き詰まり": "要対応",
    "作業中": "作業中",
    "待機中": "待ち",
    "未報告": "待ち",
    "報告済み": "対応完了",
    "停止": "対応完了",
  });
  assert.deepEqual(TABS, ["要対応", "作業中", "待ち", "対応完了"]);
});

test("tabColorOf: どのタブにも theme の色の名前がある", () => {
  assert.deepEqual(TABS.map(tabColorOf), ["blocked", "working", "working", "ansi2"]);
});

test("tabOf: thread の状態から入るタブ", () => {
  const tabOfThread = (terminal, report) => tabOf(groupOf(terminal, false, report ? marked(report) : null));
  assert.equal(tabOfThread(live("blocked")), "要対応");
  assert.equal(tabOfThread(live("idle"), "needs-you"), "要対応");
  assert.equal(tabOfThread(live("idle"), "blocked"), "要対応");
  assert.equal(tabOfThread(live("working")), "作業中");
  assert.equal(tabOfThread(live("working"), "done"), "対応完了");
  assert.equal(tabOfThread(live("idle"), "waiting"), "待ち");
  assert.equal(tabOfThread(live("idle")), "待ち");
  assert.equal(tabOfThread(live("done"), "done"), "対応完了");
  assert.equal(tabOfThread(null), "対応完了");
});

test("tabCountsOf: タブごとに数え、0 件のタブも出す", () => {
  const rows = ["あなた待ち", "許可待ち", "作業中", "作業中", "報告済み", "停止"].map((group) => ({ group }));
  assert.deepEqual(tabCountsOf(rows), { "要対応": 2, "作業中": 2, "対応完了": 2, "待ち": 0 });
  assert.deepEqual(tabCountsOf([]), { "要対応": 0, "作業中": 0, "対応完了": 0, "待ち": 0 });
  assert.deepEqual(Object.keys(tabCountsOf([])), TABS);
});

test("tabLabel: タブの名前に件数を括弧で添える", () => {
  assert.equal(tabLabel("要対応", 1), "要対応(1)");
  assert.equal(tabLabel("待ち", 0), "待ち(0)");
});

test("summaryOf: 報告が無ければ空", () => {
  assert.equal(summaryOf(live("done"), null), "");
  assert.equal(summaryOf(null, null), "");
});

test("summaryOf: 報告の印の時刻が status.json と合う報告だけを出す", () => {
  const report = { status: "done", summary: "直した", at: "2026-11-10T01:00:00Z" };
  assert.equal(summaryOf(live("done"), report, marked("done", report.at)), "直した");
  assert.equal(summaryOf(live("working"), report), "");
  assert.equal(summaryOf(live("done"), report, marked("done", "2026-11-10T02:00:00Z")), "");
});

test("summaryOf: 止まった thread には最後の報告を出す", () => {
  const report = { status: "needs-you", summary: "案を選んでほしい", at: "2026-11-10T01:00:00Z" };
  assert.equal(summaryOf(null, report), "最後の報告 needs-you: 案を選んでほしい");
});

test("signatureOf: project の thread の terminal だけを数え、増減と状態で変わる", () => {
  const other = { address: "t1", state: "live", status: "working", cwd: "/other/threads/t001" };
  const sibling = { address: "t2", state: "live", status: "working", cwd: "/p-2/threads/t001" };
  const base = signatureOf("/p", [other, sibling, live("working")]);
  assert.equal(base, signatureOf("/p", [live("working")]));
  assert.notEqual(base, signatureOf("/p", [live("done")]));
  assert.notEqual(base, signatureOf("/p", []));
  assert.equal(signatureOf("/p", [{ address: "t9", state: "live" }]), "[]");
});

test("signatureOf: threads/ の監視が止まっていても、報告・入力・done の付け直しによる写しのラベルの変化で読み直す", () => {
  // どれも terminal の状態が変わらないまま起きうる（返事だけのターンの done は、ターンが終わった後に付け直される）
  const labeled = (at) => ({ ...live("done"), labels: at === null ? {} : { report: "done", "report.at": at } });
  const signature = (at) => signatureOf("/p", [labeled(at)]);
  assert.notEqual(signature(null), signature("2026-11-10T01:00:00Z"));
  // 同じ status を続けて報告した
  assert.notEqual(signature("2026-11-10T01:00:00Z"), signature("2026-11-10T02:00:00Z"));
  // きっかけにするだけで、見出しと要約は報告の印で決める
  const thread = { id: "t001", terminal: "t7", report: { status: "done", at: "2026-11-10T01:00:00Z", summary: "直した" }, question: null, current: null };
  assert.deepEqual(rowsOf([thread], [labeled("2026-11-10T01:00:00Z")]).map((r) => [r.group, r.summary]), [["未報告", ""]]);
});

test("unreadThreadIds: thread.json を読む前の thread の terminal だけを返す", () => {
  const started = { address: "t64", state: "live", status: "working", cwd: "/p/threads/t001" };
  // bin/start が terminal の状態の報告を待ってから thread.json を書くので、その報告で読み直した時点では記録が無い
  assert.deepEqual(unreadThreadIds("/p", [started], []), ["t001"]);
  assert.deepEqual(unreadThreadIds("/p", [started], [{ id: "t001", terminal: "t64" }]), []);
  // 別の project・止まった terminal・threads/ 直下でないフォルダは数えない
  const others = [
    { address: "t1", state: "live", cwd: "/p-2/threads/t002" },
    { address: "t2", state: "finished", cwd: "/p/threads/t003" },
    { address: "t3", state: "live", cwd: "/p/threads" },
    { address: "t4", state: "live", cwd: "/p/threads/drafts" },
    { address: "t5", state: "live" },
  ];
  assert.deepEqual(unreadThreadIds("/p", others, []), []);
});

test("rowsOf: live な terminal を番号で結び、見出しの順・新しい id の順に並べる", () => {
  const threads = [
    { id: "t001", terminal: "t10", report: null },
    { id: "t002", terminal: "t11", report: null },
    { id: "t003", terminal: "t12", report: null },
    { id: "t004", terminal: "t13", report: null },
  ];
  const terminals = [
    { address: "t10", state: "live", status: "working" },
    { address: "t11", state: "live", status: "blocked" },
    { address: "t12", state: "finished", status: "done" },
    { address: "t13", state: "live", status: "working" },
  ];
  const rows = rowsOf(threads, terminals);
  assert.deepEqual(rows.map((r) => [r.thread.id, r.group]), [
    ["t002", "許可待ち"],
    ["t004", "作業中"],
    ["t001", "作業中"],
    ["t003", "停止"],
  ]);
  assert.equal(rows[3].terminal, null);
  assert.equal(rows[0].terminal.address, "t11");
});

test("age: 分・時間・日で丸める", () => {
  assert.equal(age(59_000), "<1m");
  assert.equal(age(60_000), "1m");
  assert.equal(age(59 * 60_000), "59m");
  assert.equal(age(60 * 60_000), "1h");
  assert.equal(age(23 * 3_600_000), "23h");
  assert.equal(age(49 * 3_600_000), "2d");
});

test("contextLabel: claude の statusline と同じ丸めで書き、値が無ければ空", () => {
  assert.equal(contextLabel(149_842), "150k");
  assert.equal(contextLabel(94_372), "94.4k");
  assert.equal(contextLabel(99_960), "100k");
  assert.equal(contextLabel(5_000), "5k");
  assert.equal(contextLabel(901), "901");
  assert.equal(contextLabel(undefined), "");
  assert.equal(contextLabel(null), "");
});

test("umbrellaLabel: umbrella と登録した時点の題名を並べる", () => {
  assert.equal(umbrellaLabel({ name: "demo", umbrella: "ishiyu/demo#5", umbrellaTitle: "通知を届ける" }), "ishiyu/demo#5 通知を届ける");
});

test("umbrellaLabel: 題名が無ければ umbrella だけ", () => {
  assert.equal(umbrellaLabel({ umbrella: "ishiyu/demo#5" }), "ishiyu/demo#5");
});

test("umbrellaLabel: umbrella が無い・文字列でなければ出さない", () => {
  assert.equal(umbrellaLabel({ name: "demo" }), "");
  assert.equal(umbrellaLabel({ umbrella: 5 }), "");
  assert.equal(umbrellaLabel(null), "");
});

test("rulesOf: 2 つの欄の箇条書きを項目にする", () => {
  const text = "# この repo の決まり\n\n本文\n\n## 自律的にやってよいこと\n\n- テストを流す\n  名前で絞る\n1. lint\n### 小見出し\n- push\n\n## 確認すること\n\n- main への取り込み\n\n## ほか\n\n- 拾わない\n";
  assert.deepEqual(rulesOf(text), { allow: ["テストを流す 名前で絞る", "lint", "push"], confirm: ["main への取り込み"] });
});

test("rulesOf: コメントの中（雛形の説明）は数えない", () => {
  assert.deepEqual(rulesOf("<!--\n## 確認すること\n- 例\n-->\n## 自律的にやってよいこと\n<!-- 説明 -->\n## 確認すること\n"), { allow: [], confirm: [] });
});

test("rulesOf: ファイルが無ければ空", () => {
  assert.deepEqual(rulesOf(null), { allow: [], confirm: [] });
});

test("POLICY_FILES: bin/open が repo に置く雛形と同じ名前の、coordinator 用と thread 用", () => {
  assert.deepEqual(POLICY_FILES.map((p) => p.file), ["repo-coordinator-rules.md", "repo-thread-rules.md"]);
  for (const { file } of POLICY_FILES) assert.ok(existsSync(new URL(`../src/templates/${file}`, import.meta.url)), file);
});

test("policyReposOf: project を置いた repo を先頭に、worktree の元の repo を重ねずに並べる", () => {
  const project = "/g/herdr-app-config/.local/local-projects/pj-mod";
  const texts = ["/g/app-b=tmp-a\n", null, "/g/herdr-app-config=tmp-b\n/g/app-b=tmp-c\n\n", "/g/other\nrelative\n"];
  assert.deepEqual(policyReposOf(project, texts), ["/g/herdr-app-config", "/g/app-b", "/g/other"]);
});

test("readPolicyText: 置き場（.local/local-projects）のファイルの中身を読む。空ならそのまま空、無ければ null", async () => {
  const reader = (files) => async (path) => files[path] ?? null;
  const path = "/g/app/.local/local-projects/repo-thread-rules.md";
  assert.equal(await readPolicyText(reader({ [path]: "中身" }), "/g/app", "repo-thread-rules.md"), "中身");
  assert.equal(await readPolicyText(reader({ [path]: "" }), "/g/app", "repo-thread-rules.md"), "");
  assert.equal(await readPolicyText(reader({}), "/g/app", "repo-thread-rules.md"), null);
});

test("policyCount と policyLabel: 項目の数か未設定", () => {
  const count = policyCount([{ allow: ["a"], confirm: ["b", "c"] }, { allow: [], confirm: [] }]);
  assert.equal(count, 3);
  assert.equal(policyLabel(count), "方針 3");
  assert.equal(policyLabel(0), "方針 未設定");
});

test("groupOf: 未回答の質問がある thread は、terminal が無くてもあなた待ち", () => {
  assert.equal(groupOf(null, true), "あなた待ち");
  assert.equal(groupOf(null, false), "停止");
  // 動いている（報告の印が無い）・許可待ち・エラーの thread は、質問があっても hc の状態で決める
  assert.equal(groupOf(live("working"), true), "作業中");
  // 報告の印が残っている working は止まっている thread と同じ
  assert.equal(groupOf(live("working"), true, marked("done")), "あなた待ち");
  assert.equal(groupOf(live("blocked"), true, marked("done")), "許可待ち");
  assert.equal(groupOf(live("error"), true), "エラー");
});

test("groupOf: 止まっている thread に未回答の質問があれば、報告の印が何でもあなた待ち", () => {
  // done の要約に残った判断を coordinator が質問にした（inquiry の t012・t013）
  assert.equal(groupOf(live("done"), true, marked("done")), "あなた待ち");
  assert.equal(groupOf(live("idle"), true, marked("waiting")), "あなた待ち");
  // 入力で印が消えた後
  assert.equal(groupOf(live("done"), true), "あなた待ち");
  assert.equal(groupOf(live(null), true), "あなた待ち");
  // 要対応の報告はそのまま
  assert.equal(groupOf(live("done"), true, marked("needs-you")), "あなた待ち");
  assert.equal(groupOf(live("done"), true, marked("blocked")), "行き詰まり");
  // 質問が無ければ変わらない
  assert.equal(groupOf(live("done"), false, marked("done")), "報告済み");
});

test("rowsOf: 動いている terminal でも、done の後に書いた質問のある thread を要対応に入れる", () => {
  const threads = [
    { id: "t012", terminal: "t12z", report: { status: "done", at: "2026-11-12T08:49:03Z", summary: "仕上げた" }, question: "# 仕上げ 3 点", current: marked("done", "2026-11-12T08:49:03Z") },
    { id: "t011", terminal: "t11z", report: { status: "done", at: "2026-11-12T08:00:00Z", summary: "直した" }, question: null, current: marked("done", "2026-11-12T08:00:00Z") },
  ];
  const terminals = [
    { address: "t12z", state: "live", status: "done" },
    { address: "t11z", state: "live", status: "done" },
  ];
  assert.deepEqual(rowsOf(threads, terminals).map((r) => [r.thread.id, r.group, tabOf(r.group), r.summary]), [
    ["t012", "あなた待ち", "要対応", "仕上げた"],
    ["t011", "報告済み", "対応完了", "直した"],
  ]);
});

test("rowsOf: 引き継いだ thread は、claude を止められず terminal が残っていても止まった thread として出す", () => {
  const superseded = { status: "superseded", at: "2026-12-24T04:00:00Z", summary: "t003 に引き継いだ（prompt cache が切れていたので再開せず）。それまでの最後の報告: needs-you — 案を選んでほしい", supersededBy: "t003" };
  const needsYou = { status: "needs-you", at: "2026-12-24T03:17:56Z", summary: "案を選んでほしい" };
  const threads = [
    // 引き継ぎの前の印が残り、terminal は live・done のまま
    { id: "t001", terminal: "t10", supersededBy: "t003", report: superseded, question: null, current: marked("needs-you", "2026-12-24T03:17:56Z") },
    { id: "t002", terminal: "t11", supersededBy: "t004", report: superseded, question: "# A か B か", current: marked("needs-you", "2026-12-24T03:17:56Z") },
    // 引き継いでいない thread はこれまでどおり terminal と印で決める
    { id: "t005", terminal: "t12", report: needsYou, question: null, current: marked("needs-you", "2026-12-24T03:17:56Z") },
  ];
  const terminals = [
    { address: "t10", state: "live", status: "done" },
    { address: "t11", state: "live", status: "done" },
    { address: "t12", state: "live", status: "done" },
  ];
  const rows = rowsOf(threads, terminals);
  assert.deepEqual(rows.map((r) => [r.thread.id, r.group, tabOf(r.group), r.summary, r.terminal?.address ?? null]), [
    ["t005", "あなた待ち", "要対応", "案を選んでほしい", "t12"],
    // 未回答の質問が残っていれば、止まった thread と同じくあなた待ち
    ["t002", "あなた待ち", "要対応", `最後の報告 superseded: ${superseded.summary}`, null],
    ["t001", "停止", "対応完了", `最後の報告 superseded: ${superseded.summary}`, null],
  ]);
  // terminal の無い行なので、押すと pane の中で前の報告の詳細を開く
  assert.equal(opensDetail(rows[2].group, rows[2].terminal), true);
});

test("rowsOf: 質問のある止まった thread を要対応に入れる", () => {
  const threads = [
    { id: "t001", terminal: "t10", report: null, question: "# A か B か" },
    { id: "t002", terminal: "t11", report: null, question: null },
  ];
  const rows = rowsOf(threads, []);
  assert.deepEqual(rows.map((r) => [r.thread.id, r.group, tabOf(r.group)]), [
    ["t001", "あなた待ち", "要対応"],
    ["t002", "停止", "対応完了"],
  ]);
});

test("isQuestionPending: 動いている terminal が needs-you・blocked を報告し、質問のファイルがまだ無い行だけ", () => {
  const report = (status) => ({ status, at: "2026-12-25T01:00:00Z", summary: "聞きたいことがある" });
  const cases = [
    // [説明, thread, terminal, 期待]
    ["needs-you・質問なし", { id: "t001", terminal: "t1", report: report("needs-you"), question: null, current: marked("needs-you", "2026-12-25T01:00:00Z") }, { address: "t1", state: "live", status: "idle" }, true],
    ["blocked・質問なし", { id: "t002", terminal: "t2", report: report("blocked"), question: null, current: marked("blocked", "2026-12-25T01:00:00Z") }, { address: "t2", state: "live", status: "done" }, true],
    ["needs-you・質問あり", { id: "t003", terminal: "t3", report: report("needs-you"), question: "# A か B か", current: marked("needs-you", "2026-12-25T01:00:00Z") }, { address: "t3", state: "live", status: "idle" }, false],
    ["done", { id: "t004", terminal: "t4", report: report("done"), question: null, current: marked("done", "2026-12-25T01:00:00Z") }, { address: "t4", state: "live", status: "done" }, false],
    ["terminal なし・印は needs-you", { id: "t005", terminal: "t5", report: report("needs-you"), question: null, current: marked("needs-you", "2026-12-25T01:00:00Z") }, null, false],
    ["許可待ち・印は needs-you", { id: "t006", terminal: "t6", report: report("needs-you"), question: null, current: marked("needs-you", "2026-12-25T01:00:00Z") }, { address: "t6", state: "live", status: "blocked" }, false],
  ];
  for (const [name, thread, terminal, expected] of cases) {
    const [row] = rowsOf([thread], terminal ? [terminal] : []);
    assert.equal(isQuestionPending(row), expected, name);
  }
});

test("hasQuestion と questionCount: question.md の中身があるものを数える", () => {
  const threads = [{ question: "# 問い" }, { question: null }, {}, { question: "" }];
  assert.deepEqual(threads.map(hasQuestion), [true, false, false, true]);
  assert.equal(questionCount(threads), 2);
  assert.equal(questionLabel(2), "質問 2");
});

test("questionTitleOf: 最初の見出し、無ければ最初の空でない行", () => {
  assert.equal(questionTitleOf("\n# A と B のどちらにするか\n\n## 事実と根拠\n"), "A と B のどちらにするか");
  assert.equal(questionTitleOf("## 事実と根拠\n# 後の見出し"), "事実と根拠");
  assert.equal(questionTitleOf("<!-- 下書き -->\n\n見出しの無い問い\n続き"), "見出しの無い問い");
  assert.equal(questionTitleOf(""), "");
  assert.equal(questionTitleOf(null), "");
});

test("opensDetail: あなた待ち・行き詰まり・terminal の無い行は詳細を、ほかは画面を開く", () => {
  const terminal = { address: "t7" };
  assert.deepEqual(GROUPS.map((group) => [group, opensDetail(group, terminal)]), [
    ["許可待ち", false],
    ["エラー", false],
    ["あなた待ち", true],
    ["行き詰まり", true],
    ["作業中", false],
    ["待機中", false],
    ["未報告", false],
    ["報告済み", false],
    ["停止", false],
  ]);
  assert.equal(opensDetail("停止", null), true);
});

test("detailKindOf: 選んだ側が無ければもう一方、どちらも無ければ要約", () => {
  const both = { question: "# 問い", report: { status: "needs-you", detail: "/p/threads/t001/reports/x.md" } };
  assert.equal(detailKindOf(both, "question"), "question");
  assert.equal(detailKindOf(both, "report"), "report");
  const questionOnly = { question: "# 問い", report: { status: "needs-you" } };
  assert.equal(detailKindOf(questionOnly, "report"), "question");
  const reportOnly = { question: null, report: both.report };
  assert.equal(detailKindOf(reportOnly, "question"), "report");
  assert.equal(detailKindOf({ question: null, report: { status: "done" } }, "question"), "summary");
  assert.equal(detailKindOf({ question: null, report: null }, "report"), "summary");
});

test("reportSummaryText: 写しの無い報告は status・時刻・要約を出す", () => {
  assert.equal(reportSummaryText({ status: "needs-you", at: "2026-11-12T00:00:00Z", summary: "決めてほしい" }),
    "**needs-you**（2026-11-12T00:00:00Z）\n\n決めてほしい\n\nこの報告には詳細のファイルがありません。");
  assert.equal(reportSummaryText(null), "報告はまだありません。");
});

test("threadsChanged: 質問の書き込み・移動と、溢れた束（threads/ そのもの）で読み直す", () => {
  assert.equal(threadsChanged("/p", ["/p/threads/t001/question.md"]), true);
  assert.equal(threadsChanged("/p", ["/p/threads/t001/report.md", "/p/threads/t001/questions/20261112T000000Z.md"]), false);
  assert.equal(threadsChanged("/p", ["/p/threads"]), true);
  assert.equal(threadsChanged("/p", ["/p/threads/"]), true);
  assert.equal(threadsChanged("/p", ["/p/threads/t001/status.json"]), false);
  // 監視が返すパスは /private の付いた実体のことがある
  assert.equal(threadsChanged("/p", ["/private/p/threads/t012/question.md"]), true);
  assert.equal(threadsChanged("/p", []), false);
});

test("threadsChanged: 報告の印の出入り（報告と、続きの入力）で読み直す", () => {
  assert.equal(threadsChanged("/p", ["/p/threads/t001/report-current"]), true);
  // 書き終える前の一時ファイルと、一覧が使わない入力の id では読み直さない
  assert.equal(threadsChanged("/p", ["/p/threads/t001/report-current.tmp.123", "/p/threads/t001/input-id"]), false);
});

test("threadsChanged: thread のフォルダが消えた（片付けで .deleted/ へ移った）ら読み直す", () => {
  // bin/cleanup の mv で FSEvents が返す 2 つのパス（元と先）。どちらか片方だけ届いても読み直す
  assert.equal(threadsChanged("/p", ["/p/threads/t031", "/p/threads/.deleted/t031"]), true);
  assert.equal(threadsChanged("/p", ["/p/threads/t031"]), true);
  assert.equal(threadsChanged("/p", ["/p/threads/.deleted/t031"]), true);
  assert.equal(threadsChanged("/p", ["/p/threads/t031/"]), true);
  assert.equal(threadsChanged("/p", ["/private/p/threads/t031"]), true);
});

test("threadsChanged: thread のフォルダが増えたら読み直す", () => {
  assert.equal(threadsChanged("/p", ["/p/threads/t040"]), true);
});

test("threadsChanged: フォルダの中のファイルや、thread でないフォルダの変化では読み直さない", () => {
  // 動いている thread の作業や、片付けの後に .deleted/ の中で写しを減らす書き込みは数が多い
  assert.equal(threadsChanged("/p", ["/p/threads/t039/report.md", "/p/threads/t039/reports/20261113T000000Z-done.md"]), false);
  assert.equal(threadsChanged("/p", ["/p/threads/.deleted/t031/summary.md", "/p/threads/.deleted/t031/reports"]), false);
  assert.equal(threadsChanged("/p", ["/p/threads/.deleted"]), false);
  assert.equal(threadsChanged("/p", ["/p/threads/t039/work", "/p/threads/tmp", "/p/threads/t03x"]), false);
});

test("textKey: 本文が変われば変わり、同じ本文なら同じ", () => {
  assert.equal(textKey("# 問い"), textKey("# 問い"));
  assert.notEqual(textKey("# 問い"), textKey("# 問い\n追記"));
  assert.match(textKey(""), /^[0-9a-z]+$/);
});
