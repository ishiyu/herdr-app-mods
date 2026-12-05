import { test } from "node:test";
import assert from "node:assert/strict";
import { Chalk } from "chalk";
import { Screen, isSendKey } from "../lib/screen.mjs";
import { widthOf } from "../lib/text.mjs";

const P = "/repo/.local/hc-projects/p";
const NOW = Date.parse("2026-12-05T01:00:00Z");
const QUESTION = "# t002 の質問: どちらにするか\n\n## 選択肢\n\n### A: 右に置く\n\n### B: 浮かべる\n\n## 推奨\n\nB。理由。\n";

// Ink の useInput と同じ形の key
const key = (over = {}) => ({ upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, pageUp: false, pageDown: false, home: false, end: false, return: false, escape: false, ctrl: false, shift: false, tab: false, backspace: false, delete: false, meta: false, super: false, ...over });

function screen() {
  const s = new Screen({ project: P, chalk: new Chalk({ level: 0 }) });
  s.loading = false;
  s.bin = "/mods/project-threads/bin";
  s.setData({
    threads: [
      { id: "t001", title: "報告済みの thread", terminal: "a1", model: "opus", startedAt: "2026-12-05T00:00:00Z", report: { status: "done", at: "2026-12-05T00:30:00Z", summary: "終わりました" }, question: null },
      { id: "t002", title: "質問のある thread", terminal: "a2", model: "opus", startedAt: "2026-12-05T00:00:00Z", report: { status: "needs-you", at: "2026-12-05T00:40:00Z", summary: "聞きたい" }, question: QUESTION },
      { id: "t003", title: "作業中の thread", terminal: "a3", model: "sonnet", startedAt: "2026-12-05T00:50:00Z", report: null, question: null },
    ],
    terminals: [
      { address: "a1", state: "live", status: "done", labels: { report: "done", "report.at": "2026-12-05T00:30:00Z" }, cwd: `${P}/threads/t001` },
      { address: "a2", state: "live", status: "done", labels: { report: "needs-you", "report.at": "2026-12-05T00:40:00Z" }, cwd: `${P}/threads/t002` },
      { address: "a3", state: "live", status: "working", labels: {}, cwd: `${P}/threads/t003` },
    ],
  });
  return s;
}

const text = (s, cols = 80, rows = 24) => s.render(cols, rows, NOW);

test("一覧: タブの件数・見出し・行（id・質問の印・題名・モデル・経過時間）と質問の一言を出す", () => {
  const s = screen();
  const { lines, cursor } = text(s);
  assert.equal(lines.length, 24);
  assert.equal(cursor, undefined);
  assert.match(lines[0], /^Threads · p +質問 1  3$/);
  assert.equal(lines[1], " 要対応(1)   作業中(1)   待ち(0)   対応完了(1) ");
  assert.equal(lines[2], "● あなた待ち 1");
  assert.match(lines[3], /^› t002 質問 質問のある thread +opus · 20m$/);
  assert.equal(lines[4], "    t002 の質問: どちらにするか");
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
  assert.equal(lines[4], "    終わりました");
});

test("一覧: 質問の無い行で Enter を押すと、開かずに一言を出す", () => {
  const s = screen();
  s.key("4", key(), NOW);
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.detail, null);
  assert.match(text(s).lines[1], /t001 には未回答の質問がありません/);
});

test("質問: Markdown を出し、選択肢の記号で回答欄に入れ、Ctrl+S で mod と同じ 1 行を送る", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.detail.id, "t002");
  let { lines, cursor } = text(s);
  assert.match(lines[1], /^Esc ← t002 質問のある thread/);
  assert.equal(lines[2], "t002 の質問: どちらにするか");
  assert.ok(lines.includes("B: 浮かべる  推奨 "));
  assert.ok(lines.includes("[A: 右に置く] [B: 浮かべる 推奨]"));
  assert.equal(cursor, undefined, "質問を読んでいる間はカーソルを置かない");

  // 小文字でも選択肢を選べる。回答欄に移り、補足を続けて打てる
  s.key("b", key(), NOW);
  assert.equal(s.detail.focus, "answer");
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
  const action = s.key("s", key({ ctrl: true }), NOW);
  assert.deepEqual(action, { type: "send", id: "t002", line: "t002 は B。日本語の補足 / 二行目（一覧の回答欄から）", question: QUESTION, value: "B。日本語の補足\n二行目", bin: "/mods/project-threads/bin" });
  assert.equal(s.answerState.kind, "sending");
  // 送信中は打鍵を受けず、二度押しも送らない
  s.key("x", key(), NOW);
  assert.equal(s.editor.value, "B。日本語の補足\n二行目");
  assert.equal(s.key("s", key({ ctrl: true }), NOW), null);
  assert.match(text(s).lines.at(-2), /送信中…/);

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
  const action = s.key("s", key({ ctrl: true }), NOW);
  s.sendFinished(action, { ok: false, error: "coordinator が許可の確認で止まっているので、送っていません" }, NOW);
  assert.equal(s.detail.id, "t002");
  assert.match(text(s).lines.at(-2), /^送れませんでした: coordinator が許可の確認で止まっている/);
  s.answerFor = "t999";
  s.key("", key({ escape: true }), NOW);
  s.key("", key({ escape: true }), NOW);
  assert.equal(s.detail, null);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.editor.value, "A。");
});

test("質問: 回答欄が空・送り先が分からないときは送らない", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  assert.equal(s.key("s", key({ ctrl: true }), NOW), null);
  assert.equal(s.answerState.text, "回答欄が空です");
  s.bin = null;
  s.key("A", key(), NOW);
  assert.equal(s.key("s", key({ ctrl: true }), NOW), null);
  assert.match(s.answerState.text, /coordinator を開き直してください/);
});

test("質問: 質問が回答済みになったら、その旨と報告の要約を出す", () => {
  const s = screen();
  text(s);
  s.key("", key({ return: true }), NOW);
  text(s);
  s.threads = s.threads.map((t) => (t.id === "t002" ? { ...t, question: null } : t));
  const { lines } = text(s);
  assert.match(lines[2], /質問は回答済みになりました（threads\/t002\/questions\/ に残っています）/);
  assert.ok(lines.some((l) => l.includes("聞きたい")));
});

test("送るキーは Ctrl+S と、⌘ が届く terminal での ⌘Enter", () => {
  assert.equal(isSendKey("s", key({ ctrl: true })), true);
  assert.equal(isSendKey("", key({ super: true, return: true })), true);
  assert.equal(isSendKey("", key({ return: true })), false);
  assert.equal(isSendKey("s", key()), false);
});
