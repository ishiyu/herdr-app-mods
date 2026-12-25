import { test } from "node:test";
import assert from "node:assert/strict";
import { Chalk } from "chalk";
import { Screen, isSendKey, SELECTED_STYLE, type AnswerState, type ListedThread, type SendAction } from "../src/lib/screen.ts";
import { widthOf } from "../src/lib/text.ts";

const P = "/repo/.local/local-projects/p";
const NOW = Date.parse("2026-12-05T01:00:00Z");
const QUESTION = "# t002 の質問: どちらにするか\n\n## 選択肢\n\n### A: 右に置く\n\n### B: 浮かべる\n\n## 推奨\n\nB。理由。\n";

// Ink の useInput と同じ形の key
const key = (over = {}) => ({ upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, pageUp: false, pageDown: false, home: false, end: false, return: false, escape: false, ctrl: false, shift: false, tab: false, backspace: false, delete: false, meta: false, super: false, ...over });

// pj ls --json の thread の 1 件。省いた項目は、報告の無い・質問の無い・動いている thread の値
const row = (over: Partial<ListedThread> & { id: string; tab: string; group: string; status?: string | null }) => ({
  title: null, model: null, startedAt: "2026-12-05T00:00:00Z", terminal: "a0", status: "idle", summary: "",
  report: null, question: null, questionText: null, questionPending: false, ...over,
});
const report = (status: string, at: string, summary: string) => ({ status, at, summary, detail: null, contextTokens: null });
const listing = (tabs: Record<string, number>, threads: ListedThread[], umbrella = "") => ({ version: 1, project: P, umbrella, tabs: { 要対応: 0, 作業中: 0, 待ち: 0, 対応完了: 0, ...tabs }, threads });

function screen() {
  const s = new Screen({ project: P, chalk: new Chalk({ level: 0 }) });
  s.setListing(listing({ 要対応: 1, 作業中: 1, 対応完了: 1 }, [
    row({ id: "t002", title: "質問のある thread", model: "opus", tab: "要対応", group: "あなた待ち", terminal: "a2", status: "done",
      report: report("needs-you", "2026-12-05T00:40:00Z", "聞きたい"), question: "t002 の質問: どちらにするか", questionText: QUESTION }),
    row({ id: "t003", title: "作業中の thread", model: "sonnet", startedAt: "2026-12-05T00:50:00Z", tab: "作業中", group: "作業中", terminal: "a3", status: "working" }),
    row({ id: "t001", title: "報告済みの thread", model: "opus", tab: "対応完了", group: "報告済み", terminal: "a1", status: "done",
      summary: "終わりました", report: report("done", "2026-12-05T00:30:00Z", "終わりました") }),
  ]));
  return s;
}

const text = (s: Screen, cols = 80, rows = 24) => s.render(cols, rows, NOW);

test("一覧: タブの件数・見出し・行（id・質問の印・題名・モデル・経過時間）と質問の一言を出す", () => {
  const s = screen();
  const { lines, cursor } = text(s);
  assert.equal(lines.length, 24);
  assert.equal(cursor, undefined);
  assert.match(lines[0], /^Threads · p +質問 1  3$/);
  assert.equal(lines[1], " 要対応(1)   作業中(1)   待ち(0)   対応完了(1) ");
  assert.equal(lines[2], "● あなた待ち 1");
  assert.match(lines[3], /^› t002 質問 質問のある thread +opus · 20m$/);
  // 選んだ行の 2 行目は、背景を行末まで塗るために空白で W 桁まで埋める
  assert.match(lines[4], /^    t002 の質問: どちらにするか +$/);
  assert.equal(widthOf(lines[4]), 79);
  for (const l of lines) assert.ok(widthOf(l) <= 79, `幅を超えた: ${l}`);
});

test("一覧: タブを移ると、そのタブの見出しと行を出す", () => {
  const s = screen();
  s.key("", key({ rightArrow: true }), NOW);
  assert.equal(s.tab, "作業中");
  let { lines } = text(s);
  assert.equal(lines[2], "● 作業中 1");
  assert.match(lines[3], /^› t003 作業中の thread +sonnet · 10m$/);
  s.key("4", key(), NOW);
  ({ lines } = text(s));
  assert.equal(lines[2], "● 報告済み 1");
  assert.match(lines[4], /^    終わりました +$/);
});

// 選んだ行の印（SELECTED_STYLE）を、色の印を解いて確かめる。chalk の level 0 では印が出ないので level 1（ANSI の 16 色）で描く
const COLOR = new Chalk({ level: 1 });
const [SEL_OPEN, SEL_CLOSE] = COLOR[SELECTED_STYLE]("x").split("x");
const SGR = /\x1b\[[0-9;]*m/g;

// 行の表示幅と、そのうち選んだ行の style が掛かっていない桁の数
function painted(line: string) {
  let on = false;
  let width = 0;
  let bare = 0;
  let last = 0;
  const count = (s: string) => {
    const w = widthOf(s);
    width += w;
    if (!on) bare += w;
  };
  for (const m of line.matchAll(SGR)) {
    count(line.slice(last, m.index));
    if (m[0] === SEL_OPEN) on = true;
    else if (m[0] === SEL_CLOSE || m[0] === "\x1b[0m") on = false;
    last = m.index + m[0].length;
  }
  count(line.slice(last));
  return { width, bare };
}

// 対応完了のタブに、日本語の長い題名の行・報告の要約のある行・停止した行（terminal が無い）を並べる
function colorScreen() {
  const s = new Screen({ project: P, chalk: COLOR });
  s.setListing(listing({ 対応完了: 3 }, [
    row({ id: "t011", title: "二つ目の行", model: "sonnet", tab: "対応完了", group: "報告済み", terminal: "b2", status: "done",
      summary: "終わりました", report: report("done", "2026-12-05T00:20:00Z", "終わりました") }),
    row({ id: "t010", title: "選んだ行の背景を幅いっぱいに塗って日本語の題名でも幅をそろえる", model: "opus", tab: "対応完了", group: "報告済み",
      terminal: "b1", status: "done", summary: "日本語の要約がここに入ります。長いので途中で切れることがあります",
      report: report("done", "2026-12-05T00:30:00Z", "日本語の要約がここに入ります。長いので途中で切れることがあります") }),
    row({ id: "t012", title: "止まった thread の題名", model: "opus", tab: "対応完了", group: "停止", terminal: null, status: null,
      summary: "最後の報告 done: 止まる前の要約", report: report("done", "2026-12-05T00:10:00Z", "止まる前の要約") }),
  ]));
  s.key("4", key(), NOW);
  return s;
}

// 選んだ行は行ごと包むので、先頭が印になる。タブの行も選んだタブを反転で示すが、先頭はタブの色の印なので拾わない
const selectedLines = (lines: string[]) => lines.filter((l) => l.startsWith(SEL_OPEN));

test("選んだ行: 2 行とも、行の中の文字色・太字が終わっても印が切れず、幅いっぱい（W 桁）まで続く。日本語の題名でも幅がそろう", () => {
  // 日本語（2 桁の文字）で切り詰める位置が奇数・偶数の両方になるよう、幅を 1 桁ずつ変える
  for (let cols = 36; cols <= 81; cols++) {
    for (const id of ["t010", "t011", "t012"]) {
      const s = colorScreen();
      s.selected = id;
      const { lines } = s.render(cols, 24, NOW);
      const sel = selectedLines(lines);
      assert.equal(sel.length, 2, `${cols} 桁・${id}: 選んだ行の 2 行ともに印`);
      for (const l of sel) assert.deepEqual(painted(l), { width: cols - 1, bare: 0 }, `${cols} 桁・${id}: ${JSON.stringify(l)}`);
    }
  }
});

test("選んだ行: 質問・送信済みの印（赤・緑の太字）と › の色が終わっても、反転は行末まで続く", () => {
  const s = screen();
  s.c = COLOR;
  let sel = selectedLines(text(s).lines);
  assert.equal(sel.length, 2);
  assert.match(sel[0], /質問/);
  for (const l of sel) assert.deepEqual(painted(l), { width: 79, bare: 0 }, JSON.stringify(l));
  s.answerState = { id: "t002", kind: "sent", at: NOW, question: QUESTION } as AnswerState;
  sel = selectedLines(text(s).lines);
  assert.match(sel[0], /回答を送信済み/);
  for (const l of sel) assert.deepEqual(painted(l), { width: 79, bare: 0 }, JSON.stringify(l));
});

test("選んだ行: gray の文字色を使わない（反転すると gray の区間だけ灰色の地になり、帯がまだらで読みにくいため）。選んでいない行は gray のまま", () => {
  const s = colorScreen();
  const gray = COLOR.gray("x").split("x")[0];
  for (const id of ["t010", "t012"]) {
    s.selected = id;
    const { lines } = s.render(80, 24, NOW);
    for (const l of selectedLines(lines)) assert.ok(!l.includes(gray), `${id}: ${JSON.stringify(l)}`);
    assert.ok(lines.some((l) => !l.includes(SEL_OPEN) && l.includes(gray) && l.includes("t011")), "選んでいない行の id は gray");
  }
});

test("選んでいない行・見出し・足のヘルプには、選んだ行の印を付けない", () => {
  const s = colorScreen();
  const { lines } = s.render(80, 24, NOW);
  const sel = selectedLines(lines);
  assert.equal(sel.length, 2);
  // 見出しの中は id の新しい順なので、最初は t011 を選んでいる
  assert.match(sel[0], /t011/);
  // タブの行（lines[1]）は、選んだタブを前から反転で示しているので除く
  assert.match(lines[1], /対応完了/);
  for (const l of lines.filter((x, i) => i !== 1 && !sel.includes(x))) {
    assert.ok(!l.includes(SEL_OPEN), `印が付いた: ${JSON.stringify(l)}`);
    // 選んでいない行は、空白で埋めず中身の幅のまま
    if (/t010|t012|日本語の要約|止まる前の要約/.test(l)) assert.ok(!/ $/.test(l.replace(SGR, "")), `空白で埋めた: ${JSON.stringify(l)}`);
  }
  // 下へ選び直すと、印も移る
  s.key("", key({ downArrow: true }), NOW);
  const moved = selectedLines(s.render(80, 24, NOW).lines);
  assert.equal(moved.length, 2);
  assert.match(moved[0], /t010/);
});

// needs-you を報告し、coordinator が質問をまだ書いていない行（t004）と、質問のある行（t002）を要対応に並べる
function pendingScreen(chalk = new Chalk({ level: 0 })) {
  const s = new Screen({ project: P, chalk });
  s.setListing(listing({ 要対応: 2 }, [
    row({ id: "t004", title: "質問を準備中の thread", tab: "要対応", group: "あなた待ち", terminal: "a4", status: "idle",
      summary: "聞きたいことがある", report: report("needs-you", "2026-12-05T00:50:00Z", "聞きたいことがある"), questionPending: true }),
    row({ id: "t002", title: "質問のある thread", tab: "要対応", group: "あなた待ち", terminal: "a2", status: "done",
      report: report("needs-you", "2026-12-05T00:40:00Z", "聞きたい"), question: "t002 の質問: どちらにするか", questionText: QUESTION }),
  ]));
  return s;
}

test("一覧: 質問を準備中の行は id の後に「質問を準備中」を出し、2 行目は報告の要約のまま。質問のある行は「質問」のまま、上の件数には数えない", () => {
  const s = pendingScreen();
  const { lines } = text(s);
  assert.match(lines[0], /^Threads · p +質問 1  2$/);
  assert.equal(lines[2], "● あなた待ち 2");
  assert.match(lines[3], /^› t004 質問を準備中 質問を準備中の thread +10m$/);
  assert.match(lines[4], /^ {4}聞きたいことがある +$/);
  assert.match(lines[5], /^ {2}t002 質問 質問のある thread +20m$/);
  // 押したときに開くものは変えない（質問が無いので thread の画面を開く）
  assert.deepEqual(s.key("", key({ return: true }), NOW), { type: "attach", id: "t004" });
});

test("一覧: 「質問を準備中」は質問の赤でなく、選んでいない行は灰色の太字、選んだ行は太字（gray を使わない）", () => {
  const s = pendingScreen(COLOR);
  s.selected = "t002";
  let lines = s.render(80, 24, NOW).lines;
  assert.ok(lines.some((l) => l.includes(COLOR.gray.bold("質問を準備中"))), JSON.stringify(lines));
  assert.ok(!lines.some((l) => l.includes(COLOR.red.bold("質問を準備中"))), JSON.stringify(lines));
  s.selected = "t004";
  lines = s.render(80, 24, NOW).lines;
  const [first] = selectedLines(lines);
  assert.ok(first.includes(COLOR.bold("質問を準備中")), JSON.stringify(first));
  assert.ok(!first.includes(COLOR.gray("x").split("x")[0]), JSON.stringify(first));
});

test("一覧: 見出しの印は見出しの色で描き、pj ls が知らない見出しなら色を付けずに出す", () => {
  const s = new Screen({ project: P, chalk: COLOR });
  s.setListing(listing({ 要対応: 2 }, [
    row({ id: "t009", title: "題", tab: "要対応", group: "許可待ち" }),
    row({ id: "t008", title: "題", tab: "要対応", group: "知らない見出し" }),
  ]));
  const { lines } = s.render(80, 24, NOW);
  assert.ok(lines.includes(`${COLOR.red("●")} ${COLOR.gray("許可待ち 1")}`), JSON.stringify(lines));
  assert.ok(lines.includes(`● ${COLOR.gray("知らない見出し 1")}`), JSON.stringify(lines));
});

test("色: THEME の名前は theme の色にし、選んだタブの反転にも使える", () => {
  const s = new Screen({ project: P, chalk: COLOR });
  assert.equal(s.color("blocked")("x"), COLOR.red("x"));
  assert.equal(s.color("blocked").inverse.bold("x"), COLOR.red.inverse.bold("x"));
});

test("一覧: 質問の無い行で Enter を押すと、thread の画面を開く action を返す。質問のある行では質問を開く", () => {
  const s = screen();
  s.key("4", key(), NOW);
  text(s);
  assert.deepEqual(s.key("", key({ return: true }), NOW), { type: "attach", id: "t001" });
  assert.equal(s.detail, null);
  s.key("1", key(), NOW);
  text(s);
  assert.equal(s.key("", key({ return: true }), NOW), null);
  assert.equal(s.detail!.id, "t002");
});

test("一覧: x を押すと、選んでいる行の thread の画面を隠す action を返す。行の無いタブでは何も返さない", () => {
  const s = screen();
  s.key("4", key(), NOW);
  text(s);
  assert.deepEqual(s.key("x", key(), NOW), { type: "hide", id: "t001" });
  s.key("1", key(), NOW);
  assert.deepEqual(s.key("x", key(), NOW), { type: "hide", id: "t002" });
  assert.equal(s.detail, null, "x では詳細を開かない");
  s.key("3", key(), NOW);
  assert.equal(s.key("x", key(), NOW), null);
});

test("詳細の画面: x は thread の画面を隠す action を返さない（質問の画面では選択肢・回答欄の文字として扱う）", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.detail!.id, "t002");
  assert.equal(s.key("x", key(), NOW), null);
  assert.equal(s.detail!.focus, "answer");
  assert.equal(s.key("x", key(), NOW), null);
  assert.equal(s.editor.value, "xx");
});

test("一覧: 画面の下のキーの案内に x（thread の画面を隠す）がある", () => {
  const s = screen();
  const { lines } = text(s, 120, 24);
  assert.ok(lines.some((l) => l.includes("x thread の画面を隠す")), JSON.stringify(lines));
});

test("一覧: thread の画面を開けなかった理由を一言で出す", () => {
  const s = screen();
  s.say("thread t001 の terminal（a1）は動いていません", NOW);
  assert.match(text(s).lines[1], /^thread t001 の terminal（a1）は動いていません/);
  assert.doesNotMatch(s.render(80, 24, NOW + 6000).lines[1], /動いていません/);
});

test("一覧: 見出し・タブ・要約・タブの件数は pj ls の値をそのまま出し、自分で判定しない", () => {
  const s = new Screen({ project: P, chalk: new Chalk({ level: 0 }) });
  // terminal も報告も無い thread でも、pj ls が許可待ちとしたものは許可待ちに出す（state.js の判定なら停止）
  s.setListing(listing({ 要対応: 1, 対応完了: 7 }, [
    row({ id: "t005", title: "題", tab: "要対応", group: "許可待ち", terminal: null, status: null, summary: "pj ls の要約" }),
  ], "ishiyu/demo#5 通知を届ける"));
  const { lines } = text(s);
  assert.equal(lines[1], "ishiyu/demo#5 通知を届ける");
  assert.equal(lines[2], " 要対応(1)   作業中(0)   待ち(0)   対応完了(7) ");
  assert.equal(lines[3], "● 許可待ち 1");
  assert.match(lines[5], /^ {4}pj ls の要約 +$/);
});

test("一覧: 経過時間は報告の時刻から、報告が無ければ始めた時刻から数え、どちらも無ければ出さない", () => {
  const s = new Screen({ project: P, chalk: new Chalk({ level: 0 }) });
  s.setListing(listing({ 作業中: 3 }, [
    row({ id: "t007", title: "報告のある thread", model: "opus", startedAt: "2026-12-05T00:00:00Z", tab: "作業中", group: "作業中",
      report: report("working", "2026-12-05T00:45:00Z", "途中") }),
    row({ id: "t006", title: "報告の無い thread", model: "opus", startedAt: "2026-12-05T00:30:00Z", tab: "作業中", group: "作業中" }),
    row({ id: "t005", title: "時刻の無い thread", model: "opus", startedAt: null, tab: "作業中", group: "作業中" }),
  ]));
  s.key("2", key(), NOW);
  const { lines } = text(s);
  assert.match(lines[3], /^› t007 報告のある thread +opus · 15m$/);
  assert.match(lines[4], /^ {2}t006 報告の無い thread +opus · 30m$/);
  assert.match(lines[5], /^ {2}t005 時刻の無い thread +opus$/);
});

test("一覧: 最初の一覧が届くまでは読み込み中と出す", () => {
  const s = new Screen({ project: P, chalk: new Chalk({ level: 0 }) });
  const { lines } = text(s);
  assert.match(lines[0], /^Threads · p（読み込み中）/);
  assert.equal(lines[1], " 要対応(0)   作業中(0)   待ち(0)   対応完了(0) ");
  assert.equal(lines[2], "読み込み中…");
});

test("質問: Markdown を出し、選択肢の記号で回答欄に入れ、Ctrl+S で mod と同じ 1 行を送る", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.detail!.id, "t002");
  let { lines, cursor } = text(s);
  assert.match(lines[1], /^Esc ← t002 質問のある thread/);
  assert.equal(lines[2], "t002 の質問: どちらにするか");
  assert.ok(lines.includes("B: 浮かべる  推奨 "));
  assert.ok(lines.includes("[A: 右に置く] [B: 浮かべる 推奨]"));
  assert.equal(cursor, undefined, "質問を読んでいる間はカーソルを置かない");

  // 小文字でも選択肢を選べる。回答欄に移り、補足を続けて打てる
  s.key("b", key(), NOW);
  assert.equal(s.detail!.focus, "answer");
  s.key("日本語の補足", key(), NOW);
  assert.equal(s.editor.value, "B。日本語の補足");
  ({ lines, cursor } = text(s));
  const boxLine = lines.findIndex((l) => l.startsWith("▌ B。日本語の補足"));
  assert.ok(boxLine > 0);
  // カーソルは打った文字の後ろ（日本語は 2 桁）。変換中の文字を terminal がここに描く
  assert.deepEqual(cursor, { x: 2 + widthOf("B。日本語の補足"), y: boxLine });

  // Enter は改行、Ctrl+S で送る。改行は「 / 」になる
  s.key("", key({ return: true }), NOW);
  s.key("二行目", key(), NOW);
  const action = s.key("s", key({ ctrl: true }), NOW) as SendAction;
  assert.deepEqual(action, { type: "send", id: "t002", line: "t002 は B。日本語の補足 / 二行目（一覧の回答欄から）", question: QUESTION, value: "B。日本語の補足\n二行目" });
  assert.equal(s.answerState!.kind, "sending");
  // 送信中は打鍵を受けず、二度押しも送らない
  s.key("x", key(), NOW);
  assert.equal(s.editor.value, "B。日本語の補足\n二行目");
  assert.equal(s.key("s", key({ ctrl: true }), NOW), null);
  assert.match(text(s).lines.at(-2)!, /送信中…/);

  // 送れたら一覧に戻り、行に「回答を送信済み」、一覧の上に「送りました」を出す
  s.sendFinished(action, { ok: true }, NOW);
  assert.equal(s.detail, null);
  assert.equal(s.editor.value, "");
  ({ lines } = text(s));
  assert.match(lines[2], /^t002 への答えを coordinator に送りました/);
  assert.match(lines[4], /^› t002 回答を送信済み 質問のある thread/);
});

test("質問: 送れなかったら画面に留まり、理由を出し、別の thread から戻っても打った文を戻す", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  s.key("A", key(), NOW);
  const action = s.key("s", key({ ctrl: true }), NOW) as SendAction;
  s.sendFinished(action, { ok: false, error: "coordinator が許可の確認で止まっているので、送っていません" }, NOW);
  assert.equal(s.detail!.id, "t002");
  assert.match(text(s).lines.at(-2)!, /^送れませんでした: coordinator が許可の確認で止まっている/);
  s.answerFor = "t999";
  s.key("", key({ escape: true }), NOW);
  s.key("", key({ escape: true }), NOW);
  assert.equal(s.detail, null);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.editor.value, "A。");
});

test("質問: 回答欄が空なら送らない", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.key("s", key({ ctrl: true }), NOW), null);
  assert.equal(s.answerState!.text, "回答欄が空です");
});

test("質問: 質問が回答済みになったら、その旨と報告の要約を出す", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  text(s);
  s.setListing({ ...s.listing!, threads: s.listing!.threads.map((t) => (t.id === "t002" ? { ...t, question: null, questionText: null } : t)) });
  const { lines } = text(s);
  assert.match(lines[2], /質問は回答済みになりました（threads\/t002\/questions\/ に残っています）/);
  assert.ok(lines.some((l) => l.includes("聞きたい")));
});

test("質問: 開いている質問の thread が一覧から消えたら、一覧に戻る", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.detail!.id, "t002");
  s.setListing({ ...s.listing!, threads: s.listing!.threads.filter((t) => t.id !== "t002") });
  const { lines } = text(s);
  assert.equal(s.detail, null);
  assert.equal(lines[2], "要対応の thread はありません");
});

test("送るキーは Ctrl+S と、⌘ が届く terminal での ⌘Enter", () => {
  assert.equal(isSendKey("s", key({ ctrl: true })), true);
  assert.equal(isSendKey("", key({ super: true, return: true })), true);
  assert.equal(isSendKey("", key({ return: true })), false);
  assert.equal(isSendKey("s", key()), false);
});
