// 一覧の画面の状態（選んでいるタブ・行・開いている質問・回答欄）と、キーの扱いと、画面の行の組み立て。
// Ink にもプロセスにもファイルにも触らない（app.ts が渡した pj ls --json の一覧を描き、送信と画面を開くことは action として返す）ので、
// node のテストから動かせる。どの thread をどの見出し・タブに入れるかは pj ls が決めた group・tab・summary をそのまま使い、
// 自分では判定しない。回答の 1 行の形、送信済みの印を出す条件と表示だけの関数は、一覧の mod と同じ
// 中核の core/src/state.js・answer.js・question-view.js をそのまま使う

import { Chalk, type ChalkInstance, type ForegroundColorName } from "chalk";
import type { Key } from "ink";
import {
  type Tab, TABS, tabColorOf, tabLabel, contextLabel, age, hasQuestion, questionCount, questionLabel, detailKindOf, reportSummaryText, textKey,
} from "../../../core/src/state.js";
import {
  type AnswerState, choicesOf, withChoice, answerLine, answerStateFor, isSendingFor, answerDraftFor,
} from "../../../core/src/answer.js";
import { recommendedOf } from "../../../core/src/question-view.js";
import { renderMarkdown } from "./markdown.ts";
import { truncate, padEnd, widthOf } from "./text.ts";
import * as editor from "./editor.ts";

// pj ls --json の一覧のうち、この画面が読む項目（中核の core/src/bin/pj-ls.ts の listingOf が出す形）。
// 中核は形の型を export していないので、ここに書く。項目の名前と入れ物は tests/listing-contract.test.ts が本物の pj ls と突き合わせる
export type Report = { status: string | null; at: string | null; summary: string | null; detail: string | null; contextTokens: number | null };
export type ListedThread = {
  id: string; title: string | null; model: string | null; startedAt: string | null; tab: string; group: string; terminal: string | null;
  summary: string; report: Report | null; question: string | null; questionText: string | null; questionPending: boolean;
};
export type Listing = { umbrella: string; tabs: Record<string, number>; threads: ListedThread[] };

// 回答欄の送信の状態。形は一覧の mod と同じく中核の answer.js が持つ
export type { AnswerState };
export type SendAction = { type: "send"; id: string; line: string; question: string | null; value: string };
export type Action = SendAction | { type: "attach"; id: string } | { type: "hide"; id: string } | { type: "quit" };
export type SendResult = { ok: true } | { ok: false; error: string };
// Ink の useInput の key。画面は無い項目を押されていないと読むので、テストは要る項目だけで呼べる
export type KeyInput = Partial<Key>;
type Detail = { id: string; focus: "question" | "answer"; scroll: number; sawQuestion: boolean };

// 回答欄から送れた後、一覧の上に「送りました」を出しておく時間（一覧の mod と同じ）
export const SENT_NOTICE_MS = 20000;
// thread の画面を開けなかった理由（pj attach の stderr）などの一言を出しておく時間
const NOTICE_MS = 5000;
// 回答欄の高さ（折った行の数）
const BOX_MIN = 3;
const BOX_MAX = 8;

// mod の theme の色の名前を、terminal の ANSI の色に読み替える（色の値は rex の theme が決める）
const THEME = { blocked: "red", working: "yellow", idle: "gray", done: "blue", dim: "gray", ansi2: "green", accent: "magenta" } satisfies Record<string, ForegroundColorName>;
type ThemeColor = keyof typeof THEME;
// 見出しの印の色（一覧の mod の COLOR と同じ対応）
const GROUP_COLOR: Partial<Record<string, ThemeColor>> = {
  "許可待ち": "blocked", "エラー": "blocked", "あなた待ち": "blocked", "行き詰まり": "blocked",
  "作業中": "working", "待機中": "working", "未報告": "idle", "報告済み": "done", "停止": "dim",
};
// 選んだ行（2 行とも）に幅いっぱい掛ける chalk の style。背景色（明るい黒の bgBlackBright）は rex の theme で読みにくかったので、
// theme の地の色と文字の色を入れ替えるだけの反転にしている。反転は 1 文字ずつ色を入れ替えるので、gray の文字はその区間だけ
// 灰色の地に地の色の字となって帯がまだらになり読みにくい。そのため選んだ行では gray を使わない（rowLines）
export const SELECTED_STYLE = "inverse";

// 送るキー。⌘Enter は rex か macOS が取る見込みなので Ctrl+S を主にし、kitty keyboard protocol で ⌘（super）が届く terminal では ⌘Enter も受ける
export function isSendKey(input: string, key: KeyInput) {
  return (key.ctrl && input === "s") || (key.super && key.return);
}

// pj ls --json の thread の 1 件を、state.js・answer.js の表示の関数が読む thread の形（question は question.md の全文）にする
function asThread(x: ListedThread) {
  return { id: x.id, question: x.questionText, report: x.report };
}

export class Screen {
  project: string;
  c: ChalkInstance;
  listing: Listing | null;
  errors: Record<string, string>;
  tab: Tab;
  selected: string | null;
  listScroll: number;
  detail: Detail | null;
  editor: editor.Editor;
  answerFor: string | null;
  answerState: AnswerState | null;
  notice: { text: string; until: number } | null;
  bodyCache: { key: string | null; lines: string[] };
  layout: { bodyHeight: number; boxWidth: number; listHeight: number };

  constructor({ project, chalk = new Chalk() }: { project: string; chalk?: ChalkInstance }) {
    this.project = project;
    this.c = chalk;
    // pj ls --json の一覧。最初の 1 行が届くまでは null（読み込み中）
    this.listing = null;
    // 画面の上に出す読めなかった・見張れなかったことの一覧（{ key: 文 }）
    this.errors = {};
    this.tab = TABS[0];
    this.selected = null;
    this.listScroll = 0;
    // 開いている質問。{ id, focus: "question" | "answer", scroll, sawQuestion }。null なら一覧
    this.detail = null;
    this.editor = editor.emptyEditor();
    // 回答欄の文がどの thread への答えか（一覧の mod の answerFor と同じ）
    this.answerFor = null;
    // 送信の状態（一覧の mod の answerState と同じ形）
    this.answerState = null;
    this.notice = null;
    this.bodyCache = { key: null, lines: [] };
    // 直前に描いたときの寸法。キーの扱い（ページ送り・回答欄の上下）で使う
    this.layout = { bodyHeight: 10, boxWidth: 40, listHeight: 10 };
  }

  setListing(listing: Listing): void {
    this.listing = listing;
  }

  get loading(): boolean {
    return this.listing === null;
  }

  // 一覧の行。pj ls が見出しの順（同じ見出しの中は新しい id が上）に並べてある
  threads(): ListedThread[] {
    return this.listing?.threads ?? [];
  }

  tabRows(all: ListedThread[] = this.threads()): ListedThread[] {
    return all.filter((x) => x.tab === this.tab);
  }

  say(text: string, now = Date.now()): void {
    this.notice = { text, until: now + NOTICE_MS };
  }

  openDetail(thread: ListedThread): void {
    this.detail = { id: thread.id, focus: "question", scroll: 0, sawQuestion: false };
    // 同じ thread を開き直したときは書きかけを残す。別の thread から戻ったときは、送信中か送れなかった答えを戻す
    if (this.answerFor !== thread.id) {
      this.editor = editor.emptyEditor(answerDraftFor(this.answerState, thread.id));
      this.answerFor = thread.id;
    }
  }

  // キー 1 つ。送るときは { type: "send", id, line, ... } を、thread の画面を開くときは { type: "attach", id } を、
  // 隠すときは { type: "hide", id } を、終わるときは { type: "quit" } を返す
  key(input: string, key: KeyInput, now = Date.now()): Action | null {
    if (this.detail !== null) return this.detailKey(this.detail, input, key, now);
    return this.listKey(input, key);
  }

  listKey(input: string, key: KeyInput): Action | null {
    const list = this.tabRows();
    const at = Math.max(0, list.findIndex((x) => x.id === this.selected));
    const move = (delta: number) => {
      if (!list.length) return;
      this.selected = list[Math.min(list.length - 1, Math.max(0, at + delta))].id;
    };
    const switchTab = (delta: number) => {
      this.tab = TABS[(TABS.indexOf(this.tab) + delta + TABS.length) % TABS.length];
      this.selected = null;
      this.listScroll = 0;
    };
    if (key.upArrow || input === "k") move(-1);
    else if (key.downArrow || input === "j") move(1);
    else if (key.pageUp) move(-Math.max(1, Math.floor(this.layout.listHeight / 2)));
    else if (key.pageDown) move(Math.max(1, Math.floor(this.layout.listHeight / 2)));
    else if (key.leftArrow || input === "h" || (key.tab && key.shift)) switchTab(-1);
    else if (key.rightArrow || input === "l" || key.tab) switchTab(1);
    else if (/^[1-4]$/.test(input)) {
      this.tab = TABS[Number(input) - 1];
      this.selected = null;
      this.listScroll = 0;
    } else if (key.return) {
      const row = list[at];
      if (!row) return null;
      if (hasQuestion(asThread(row))) this.openDetail(row);
      else return { type: "attach", id: row.id };
    } else if (input === "x") {
      const row = list[at];
      if (!row) return null;
      return { type: "hide", id: row.id };
    } else if (input === "q") return { type: "quit" };
    return null;
  }

  detailKey(d: Detail, input: string, key: KeyInput, now: number): Action | null {
    const sending = isSendingFor(this.answerState, d.id);
    const page = Math.max(1, this.layout.bodyHeight - 1);
    if (isSendKey(input, key)) return this.sendRequest(now);
    if (key.pageUp) {
      d.scroll -= page;
      return null;
    }
    if (key.pageDown) {
      d.scroll += page;
      return null;
    }
    if (d.focus === "question") {
      if (key.escape) this.detail = null;
      else if (key.tab) d.focus = "answer";
      else if (key.upArrow) d.scroll -= 1;
      else if (key.downArrow) d.scroll += 1;
      else if (key.home) d.scroll = 0;
      else if (key.end) d.scroll = Number.MAX_SAFE_INTEGER;
      else if (input && !key.ctrl && !key.meta && !sending) {
        const thread = this.threads().find((x) => x.id === d.id);
        const choice = /^[a-zA-Z]$/.test(input) ? choicesOf(thread?.questionText).find((c) => c.key === input.toUpperCase()) : undefined;
        if (choice) {
          // 選択肢の記号を回答欄の先頭に入れ、補足を続けて打てるよう回答欄へ移る（mod の選択肢のボタンと同じ）
          this.editor = editor.emptyEditor(withChoice(this.editor.value, choice.key));
        } else {
          // 選択肢でない文字（日本語の確定など）は、回答欄に移ってそのまま入れる
          this.editor = editor.insert(this.editor, input);
        }
        d.focus = "answer";
      }
      return null;
    }
    // 回答欄
    if (key.escape || key.tab) {
      d.focus = "question";
      return null;
    }
    if (sending) return null;
    const w = this.layout.boxWidth;
    if (key.return) this.editor = editor.insert(this.editor, "\n");
    else if (key.backspace) this.editor = editor.backspace(this.editor);
    else if (key.delete) this.editor = editor.deleteForward(this.editor);
    else if (key.leftArrow) this.editor = editor.left(this.editor);
    else if (key.rightArrow) this.editor = editor.right(this.editor);
    else if (key.upArrow) this.editor = editor.up(this.editor, w);
    else if (key.downArrow) this.editor = editor.down(this.editor, w);
    else if (key.home || (key.ctrl && input === "a")) this.editor = editor.lineStart(this.editor);
    else if (key.end || (key.ctrl && input === "e")) this.editor = editor.lineEnd(this.editor);
    else if (input && !key.ctrl && !key.meta) this.editor = editor.insert(this.editor, input);
    return null;
  }

  // 貼り付け（bracketed paste）。開いている質問の回答欄に入れる
  paste(text: string): void {
    if (this.detail === null || isSendingFor(this.answerState, this.detail.id)) return;
    this.editor = editor.insert(this.editor, text);
    this.detail.focus = "answer";
  }

  // 開いている質問への答えを送る準備。送れるなら送信中にして { type: "send", ... } を返す（一覧の mod の sendAnswer と同じ判定）
  sendRequest(now = Date.now()): SendAction | null {
    const id = this.detail?.id;
    if (!id || isSendingFor(this.answerState, id)) return null;
    const value = this.editor.value;
    const line = answerLine(id, value);
    if (line === null) {
      this.answerState = { id, kind: "error", text: "回答欄が空です" };
      return null;
    }
    // user が読んで答えた質問の文。送れた後に question.md が次の問いへ書き直されたかを、これと比べて見分ける
    const question = this.threads().find((x) => x.id === id)?.questionText ?? null;
    this.answerState = { id, kind: "sending", text: "", question, value };
    return { type: "send", id, line, question, value };
  }

  // pj answer が終わった。result は { ok: true } か { ok: false, error }
  sendFinished(request: SendAction, result: SendResult, now = Date.now()): void {
    const { id, question, value } = request;
    const next: AnswerState = result.ok
      ? { id, kind: "sent", text: "", at: now, question }
      : { id, kind: "error", text: result.error, value };
    if (next.kind === "sent") {
      // 送れた文は消す。送っている間に別の thread の質問へ移っていたら、そちらの回答欄には触らない
      if (this.answerFor === id) this.editor = editor.emptyEditor();
      // 送れたらその質問の画面を閉じて一覧に戻る（一覧の mod と同じ）
      if (this.detail?.id === id) this.detail = null;
    }
    this.answerState = next;
  }

  // 画面の行を組み立てる。{ lines: 色の付いた行（rows 行ちょうど）, cursor: { x, y } | undefined } を返す。
  // cursor は回答欄に文字を打っているときだけ置く（日本語の変換中の文字を terminal がそこに描く）
  render(columns: number, rows: number, now = Date.now()): { lines: string[]; cursor: { x: number; y: number } | undefined } {
    const W = Math.max(20, columns - 1);
    const all = this.threads();
    const top = this.headerLines(all, W, now);
    const open = this.detail;
    const thread = open === null ? undefined : all.find((x) => x.id === open.id);
    if (thread === undefined) this.detail = null;
    const body = open !== null && thread !== undefined
      ? this.detailLines(open, thread, W, rows - top.length, now)
      : { lines: this.listLines(all, W, rows - top.length, now), cursor: undefined };
    const lines = [...top, ...body.lines].slice(0, rows);
    while (lines.length < rows) lines.push("");
    const cursor = body.cursor && body.cursor.y + top.length < rows ? { x: body.cursor.x, y: body.cursor.y + top.length } : undefined;
    return { lines, cursor };
  }

  // 名前は THEME の鍵に縛る。中核の state.js の tabColorOf が返す色の名前を THEME に無いものに変えると、型の検査が落ちる
  color(name: ThemeColor): ChalkInstance {
    return this.c[THEME[name]];
  }

  headerLines(all: ListedThread[], W: number, now: number): string[] {
    const c = this.c;
    const questions = questionCount(all.map(asThread));
    const right = [questions > 0 ? c.bold.red(questionLabel(questions)) : "", c.gray(String(all.length))].filter(Boolean).join("  ");
    const rightWidth = (questions > 0 ? widthOf(questionLabel(questions)) + 2 : 0) + widthOf(String(all.length));
    const name = `Threads · ${this.project.split("/").pop()}${this.loading ? "（読み込み中）" : ""}`;
    const lines = [c.gray(padEnd(name, W - rightWidth)) + right];
    if (this.listing?.umbrella) lines.push(c.gray(truncate(this.listing.umbrella, W)));
    for (const text of Object.values(this.errors)) if (text) lines.push(c.red(truncate(text, W)));
    if (this.notice && now < this.notice.until) lines.push(c.yellow(truncate(this.notice.text, W)));
    return lines;
  }

  listLines(all: ListedThread[], W: number, height: number, now: number): string[] {
    const c = this.c;
    const counts = this.listing?.tabs ?? Object.fromEntries(TABS.map((tab) => [tab, 0]));
    const tabs = TABS.map((tab) => {
      const color = this.color(tabColorOf(tab));
      const label = ` ${tabLabel(tab, counts[tab])} `;
      if (tab === this.tab) return color.inverse.bold(label);
      return counts[tab] > 0 ? color(label) : c.gray(label);
    }).join(" ");
    const out = [tabs];
    const sentThread = all.find((x) => x.id === this.answerState?.id);
    const sentState: AnswerState | null = sentThread ? answerStateFor(this.answerState, asThread(sentThread)) : null;
    if (sentState?.kind === "sent" && now - sentState.at < SENT_NOTICE_MS) {
      out.push(c.green(truncate(`${sentState.id} への答えを coordinator に送りました。coordinator が thread に伝えると、質問は回答済みになります`, W)));
    }
    const list = this.tabRows(all);
    if (!list.length) {
      out.push(c.gray(this.loading ? "読み込み中…" : !all.length ? "thread はまだありません" : `${this.tab}の thread はありません`));
    }
    if (list.length && !list.some((x) => x.id === this.selected)) this.selected = list[0].id;
    // 見出しと行を並べ、選んでいる行が見える範囲にずらす。行は見出しの順に並んでいるので、見出しが変わるところに見出しを置く
    const items: string[] = [];
    let selStart = 0;
    let selEnd = 0;
    let group: string | null = null;
    for (const x of list) {
      if (x.group !== group) {
        group = x.group;
        const count = list.filter((y) => y.group === group).length;
        // pj ls が知らない見出しを返したら、印に色を付けない
        const mark = GROUP_COLOR[group];
        items.push(`${mark === undefined ? "●" : this.color(mark)("●")} ${c.gray(`${group} ${count}`)}`);
      }
      const lines = this.rowLines(x, W, now);
      if (x.id === this.selected) {
        selStart = items.length;
        selEnd = items.length + lines.length;
      }
      items.push(...lines);
    }
    const listHeight = Math.max(1, height - out.length - 1);
    this.layout.listHeight = listHeight;
    if (selStart < this.listScroll) this.listScroll = Math.max(0, selStart - 1);
    if (selEnd > this.listScroll + listHeight) this.listScroll = selEnd - listHeight;
    this.listScroll = Math.max(0, Math.min(this.listScroll, Math.max(0, items.length - listHeight)));
    out.push(...items.slice(this.listScroll, this.listScroll + listHeight));
    while (out.length < height - 1) out.push("");
    out.push(c.gray(truncate("↑↓ 選ぶ  ←→ タブ  Enter 質問か thread の画面を開く  x thread の画面を隠す  q 終わる", W)));
    return out;
  }

  rowLines(thread: ListedThread, W: number, now: number): string[] {
    const c = this.c;
    const selected = thread.id === this.selected;
    const since = Date.parse(thread.report?.at ?? thread.startedAt ?? "");
    const meta = [thread.model, contextLabel(thread.report?.contextTokens), Number.isNaN(since) ? "" : age(now - since)].filter(Boolean).join(" · ");
    const question = hasQuestion(asThread(thread));
    const sent = question && answerStateFor(this.answerState, asThread(thread))?.kind === "sent";
    // 質問を準備中は、まだ答えるものが無いので質問の赤でなく目立たない色にする
    const mark = question ? (sent ? "回答を送信済み" : "質問") : thread.questionPending ? "質問を準備中" : "";
    const lead = `${selected ? "›" : " "} ${thread.id} ${mark ? `${mark} ` : ""}`;
    let titleWidth = W - widthOf(lead) - widthOf(meta) - 2;
    const showMeta = titleWidth >= 12;
    if (!showMeta) titleWidth = W - widthOf(lead);
    const title = padEnd(thread.title ?? "", titleWidth);
    const dim = selected ? (s: string) => s : c.gray;
    const styledTitle = thread.terminal === null ? dim(title) : selected ? c.bold(title) : title;
    const line1 = (selected ? c.cyan.bold("›") : " ") + " " + dim(thread.id) + " "
      + (mark ? `${sent ? c.green.bold(mark) : question ? c.red.bold(mark) : selected ? c.bold(mark) : c.gray.bold(mark)} ` : "")
      + styledTitle + (showMeta ? `  ${dim(meta)}` : "");
    // 質問があれば報告の要約より質問の一言を出す（mod と同じ）
    const note = question ? thread.question : thread.summary;
    const text = note ? truncate(note, W - 4) : "";
    const lines = note ? [line1, `    ${question ? text : dim(text)}`] : [line1];
    if (!selected) return lines;
    // 反転が行の途中で切れないよう、空白を足して W 桁にしてから行ごと包む（widthOf は色の印を数えない）。
    // chalk は包んだ文字列の中の文字色・太字の終わりの印を反転の終わりと別に扱うので、反転は行末まで続く
    return lines.map((l) => c[SELECTED_STYLE](l + " ".repeat(Math.max(0, W - widthOf(l)))));
  }

  detailLines(d: Detail, thread: ListedThread, W: number, height: number, now: number): { lines: string[]; cursor: { x: number; y: number } | undefined } {
    const c = this.c;
    const question = hasQuestion(asThread(thread));
    if (question) d.sawQuestion = true;
    const kind = detailKindOf(asThread(thread), "question");
    const out: string[] = [];
    out.push(`${c.gray("Esc ←")} ${c.gray(thread.id)} ${thread.terminal === null ? c.gray(truncate(thread.title ?? "", W - 12)) : c.bold(truncate(thread.title ?? "", W - 12))}`);
    if (d.sawQuestion && !question) {
      out.push(c.gray(truncate(`質問は回答済みになりました（threads/${thread.id}/questions/ に残っています）`, W)));
    }
    // 質問の文（無くなったら報告の要約。最後の報告のファイルを開くのは次の段）
    // kind が question になるのは questionText が文字列のとき（detailKindOf が hasQuestion で決める）
    const text = kind === "question" ? thread.questionText as string : reportSummaryText(thread.report);
    const recommended = kind === "question" ? recommendedOf(text) : [];
    const cacheKey = `${kind}-${thread.id}-${textKey(text)}-${W}`;
    if (this.bodyCache.key !== cacheKey) this.bodyCache = { key: cacheKey, lines: renderMarkdown(text, W, recommended, c) };
    const panel = kind === "question" ? this.answerLines(d, thread, recommended, W) : { lines: [], caret: null };
    const help = d.focus === "answer"
      ? "Ctrl+S 送る  Enter 改行  Tab/Esc 質問へ戻る  PgUp/PgDn 質問を送る"
      : "↑↓ PgUp PgDn 読む  A〜Z 選択肢を入れる  Tab 回答欄へ  Ctrl+S 送る  Esc 一覧へ";
    const bodyHeight = Math.max(1, height - out.length - panel.lines.length - 1);
    this.layout.bodyHeight = bodyHeight;
    const body = this.bodyCache.lines;
    d.scroll = Math.max(0, Math.min(d.scroll, Math.max(0, body.length - bodyHeight)));
    const visible = body.slice(d.scroll, d.scroll + bodyHeight);
    while (visible.length < bodyHeight) visible.push("");
    out.push(...visible);
    const panelTop = out.length;
    out.push(...panel.lines);
    const more = body.length > bodyHeight ? `  ${d.scroll + 1}-${Math.min(body.length, d.scroll + bodyHeight)}/${body.length} 行` : "";
    out.push(c.gray(truncate(help + more, W)));
    const cursor = panel.caret && d.focus === "answer" ? { x: panel.caret.x, y: panelTop + panel.caret.y } : undefined;
    return { lines: out, cursor };
  }

  answerLines(d: Detail, thread: ListedThread, recommended: string[], W: number): { lines: string[]; caret: { x: number; y: number } | null } {
    const c = this.c;
    const state: AnswerState | null = answerStateFor(this.answerState, asThread(thread));
    const sending = state?.kind === "sending";
    const out = [c.gray("─".repeat(W))];
    // 選択肢（question.md の「### A: <案の名前>」）。推奨は「推奨」の印を付ける
    const chips = choicesOf(thread.questionText).map((ch) => {
      const rec = recommended.includes(ch.key);
      const name = truncate(`${ch.key}: ${ch.name}`, 36);
      return { text: `[${name}${rec ? " 推奨" : ""}]`, styled: rec ? c.magenta(`[${name} `) + c.magenta.bold("推奨") + c.magenta("]") : c.white(`[${name}]`) };
    });
    let line = "";
    let used = 0;
    for (const chip of chips) {
      const w = widthOf(chip.text);
      if (used > 0 && used + 1 + w > W) {
        out.push(line);
        line = "";
        used = 0;
      }
      line += (used > 0 ? " " : "") + (sending ? c.gray(chip.text) : chip.styled);
      used += (used > 0 ? 1 : 0) + w;
    }
    if (line) out.push(line);
    // 回答欄。送信中は送った文を薄く出す（mod と同じく、送信中は打鍵を受けない）
    const prefix = d.focus === "answer" && !sending ? c.cyan("▌ ") : c.gray("│ ");
    const boxWidth = W - 2;
    this.layout.boxWidth = boxWidth;
    const value = sending ? (state.value ?? "") : this.editor.value;
    const cursor = sending ? value.length : this.editor.cursor;
    const { rows, row, col } = editor.caretOf(value, cursor, boxWidth);
    const height = Math.min(BOX_MAX, Math.max(BOX_MIN, rows.length));
    const scroll = Math.max(0, Math.min(row - height + 1, rows.length - height));
    const boxTop = out.length;
    for (let i = 0; i < height; i++) {
      const r = rows[scroll + i];
      const text = r ? r.text : "";
      out.push(prefix + (sending ? c.gray(text) : text));
    }
    if (value === "" && !sending) {
      out[boxTop] = prefix + c.gray(truncate(d.focus === "answer" ? "答えを書く（日本語も可）" : "A〜Z で選択肢を入れる。Tab で回答欄へ", boxWidth));
    }
    const status = state === null ? c.gray(`Ctrl+S で、coordinator に「${thread.id} は …」として送ります`)
      : sending ? c.gray("送信中…（coordinator の入力欄に書きかけがあると、最大 1 分待ちます）")
        : state.kind === "sent" ? c.green("送りました。coordinator が thread に伝えると、質問は回答済みになります")
          : c.red(`送れませんでした: ${state.text}`);
    // 色の付いた行は、幅を超えた分を Ink（Text の truncate-end）が切り詰める
    out.push(status);
    return { lines: out, caret: sending ? null : { x: 2 + col, y: boxTop + (row - scroll) } };
  }
}
