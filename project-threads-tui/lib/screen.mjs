// 一覧の画面の状態（選んでいるタブ・行・開いている質問・回答欄）と、キーの扱いと、画面の行の組み立て。
// Ink にも hc にもファイルにも触らない（main.mjs が渡したデータを描き、送信は action として返す）ので、node のテストから動かせる。
// どの thread をどの見出し・タブに入れるか、回答の 1 行の形、送信済みの印を出す条件は、一覧の mod と同じ
// project-threads/state.js・answer.js・question-view.js をそのまま使う

import { Chalk } from "chalk";
import {
  GROUPS, TABS, tabOf, tabColorOf, tabCountsOf, tabLabel, rowsOf, contextLabel, age,
  hasQuestion, questionCount, questionTitleOf, questionLabel, detailKindOf, reportSummaryText, textKey,
} from "../../project-threads/state.js";
import { choicesOf, withChoice, answerLine, answerStateFor, isSendingFor, answerDraftFor } from "../../project-threads/answer.js";
import { recommendedOf } from "../../project-threads/question-view.js";
import { renderMarkdown } from "./markdown.mjs";
import { truncate, padEnd, widthOf } from "./text.mjs";
import * as editor from "./editor.mjs";

// 回答欄から送れた後、一覧の上に「送りました」を出しておく時間（一覧の mod と同じ）
export const SENT_NOTICE_MS = 20000;
// 「質問がありません」などの一言を出しておく時間
const NOTICE_MS = 5000;
// 回答欄の高さ（折った行の数）
const BOX_MIN = 3;
const BOX_MAX = 8;

// mod の theme の色の名前を、terminal の ANSI の色に読み替える（色の値は rex の theme が決める）
const THEME = { blocked: "red", working: "yellow", idle: "gray", done: "blue", dim: "gray", ansi2: "green", accent: "magenta" };
// 見出しの印の色（一覧の mod の COLOR と同じ対応）
const GROUP_COLOR = {
  "許可待ち": "blocked", "エラー": "blocked", "あなた待ち": "blocked", "行き詰まり": "blocked",
  "作業中": "working", "待機中": "working", "未報告": "idle", "報告済み": "done", "停止": "dim",
};
// 選んだ行（2 行とも）に幅いっぱい掛ける chalk の style。背景色（明るい黒の bgBlackBright）は rex の theme で読みにくかったので、
// theme の地の色と文字の色を入れ替えるだけの反転にしている。反転は 1 文字ずつ色を入れ替えるので、gray の文字はその区間だけ
// 灰色の地に地の色の字となって帯がまだらになり読みにくい。そのため選んだ行では gray を使わない（rowLines）
export const SELECTED_STYLE = "inverse";

// 送るキー。⌘Enter は rex か macOS が取る見込みなので Ctrl+S を主にし、kitty keyboard protocol で ⌘（super）が届く terminal では ⌘Enter も受ける
export function isSendKey(input, key) {
  return (key.ctrl && input === "s") || (key.super && key.return);
}

export class Screen {
  constructor({ project, chalk = new Chalk() }) {
    this.project = project;
    this.c = chalk;
    this.threads = [];
    this.terminals = [];
    this.umbrella = "";
    // coordinator が使う bin/ のフォルダ（project.json の coordinator.bin）。無ければ回答欄から送れない
    this.bin = null;
    // 画面の上に出す読めなかった・見張れなかったことの一覧（{ key: 文 }）
    this.errors = {};
    this.loading = true;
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

  setData({ threads, terminals }) {
    if (threads) this.threads = threads;
    if (terminals) this.terminals = terminals;
  }

  rows() {
    return rowsOf(this.threads, this.terminals);
  }

  tabRows(rows = this.rows()) {
    return GROUPS.filter((g) => tabOf(g) === this.tab).flatMap((g) => rows.filter((r) => r.group === g));
  }

  say(text, now = Date.now()) {
    this.notice = { text, until: now + NOTICE_MS };
  }

  openDetail(thread) {
    this.detail = { id: thread.id, focus: "question", scroll: 0, sawQuestion: false };
    // 同じ thread を開き直したときは書きかけを残す。別の thread から戻ったときは、送信中か送れなかった答えを戻す
    if (this.answerFor !== thread.id) {
      this.editor = editor.emptyEditor(answerDraftFor(this.answerState, thread.id));
      this.answerFor = thread.id;
    }
  }

  // キー 1 つ。送るときは { type: "send", id, line } を、終わるときは { type: "quit" } を返す
  key(input, key, now = Date.now()) {
    if (this.detail !== null) return this.detailKey(input, key, now);
    return this.listKey(input, key, now);
  }

  listKey(input, key, now) {
    const list = this.tabRows();
    const at = Math.max(0, list.findIndex((r) => r.thread.id === this.selected));
    const move = (delta) => {
      if (!list.length) return;
      this.selected = list[Math.min(list.length - 1, Math.max(0, at + delta))].thread.id;
    };
    const switchTab = (delta) => {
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
      if (hasQuestion(row.thread)) this.openDetail(row.thread);
      else this.say(`${row.thread.id} には未回答の質問がありません（thread の画面・最後の報告を開くのは次の段で作ります）`, now);
    } else if (input === "q") return { type: "quit" };
    return null;
  }

  detailKey(input, key, now) {
    const d = this.detail;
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
        const thread = this.threads.find((x) => x.id === d.id);
        const choice = /^[a-zA-Z]$/.test(input) ? choicesOf(thread?.question).find((c) => c.key === input.toUpperCase()) : undefined;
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
  paste(text) {
    if (this.detail === null || isSendingFor(this.answerState, this.detail.id)) return;
    this.editor = editor.insert(this.editor, text);
    this.detail.focus = "answer";
  }

  // 開いている質問への答えを送る準備。送れるなら送信中にして { type: "send", ... } を返す（一覧の mod の sendAnswer と同じ判定）
  sendRequest(now = Date.now()) {
    const id = this.detail?.id;
    if (!id || isSendingFor(this.answerState, id)) return null;
    const value = this.editor.value;
    const line = answerLine(id, value);
    if (line === null) {
      this.answerState = { id, kind: "error", text: "回答欄が空です" };
      return null;
    }
    if (this.bin === null) {
      this.answerState = { id, kind: "error", text: "coordinator を開き直してください（開き直すと、送り先のスクリプトの場所が project.json に書かれます）", value };
      return null;
    }
    // user が読んで答えた質問の文。送れた後に question.md が次の問いへ書き直されたかを、これと比べて見分ける
    const question = this.threads.find((x) => x.id === id)?.question ?? null;
    this.answerState = { id, kind: "sending", text: "", question, value };
    return { type: "send", id, line, question, value, bin: this.bin };
  }

  // bin/answer が終わった。result は { ok: true } か { ok: false, error }
  sendFinished(request, result, now = Date.now()) {
    const { id, question, value } = request;
    const next = result.ok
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
  render(columns, rows, now = Date.now()) {
    const W = Math.max(20, columns - 1);
    const all = this.rows();
    const top = this.headerLines(all, W, now);
    if (this.detail !== null && !all.some((r) => r.thread.id === this.detail.id)) this.detail = null;
    const body = this.detail !== null
      ? this.detailLines(all.find((r) => r.thread.id === this.detail.id), W, rows - top.length, now)
      : { lines: this.listLines(all, W, rows - top.length, now), cursor: undefined };
    const lines = [...top, ...body.lines].slice(0, rows);
    while (lines.length < rows) lines.push("");
    const cursor = body.cursor && body.cursor.y + top.length < rows ? { x: body.cursor.x, y: body.cursor.y + top.length } : undefined;
    return { lines, cursor };
  }

  color(name) {
    return this.c[THEME[name] ?? name] ?? ((s) => s);
  }

  headerLines(all, W, now) {
    const c = this.c;
    const questions = questionCount(this.threads);
    const right = [questions > 0 ? c.bold.red(questionLabel(questions)) : "", c.gray(String(all.length))].filter(Boolean).join("  ");
    const rightWidth = (questions > 0 ? widthOf(questionLabel(questions)) + 2 : 0) + widthOf(String(all.length));
    const name = `Threads · ${this.project.split("/").pop()}${this.loading ? "（読み込み中）" : ""}`;
    const lines = [c.gray(padEnd(name, W - rightWidth)) + right];
    if (this.umbrella) lines.push(c.gray(truncate(this.umbrella, W)));
    for (const text of Object.values(this.errors)) if (text) lines.push(c.red(truncate(text, W)));
    if (this.notice && now < this.notice.until) lines.push(c.yellow(truncate(this.notice.text, W)));
    return lines;
  }

  listLines(all, W, height, now) {
    const c = this.c;
    const counts = tabCountsOf(all);
    const tabs = TABS.map((tab) => {
      const color = this.color(tabColorOf(tab));
      const label = ` ${tabLabel(tab, counts[tab])} `;
      if (tab === this.tab) return color.inverse.bold(label);
      return counts[tab] > 0 ? color(label) : c.gray(label);
    }).join(" ");
    const out = [tabs];
    const sentState = answerStateFor(this.answerState, this.threads.find((x) => x.id === this.answerState?.id));
    if (sentState?.kind === "sent" && now - sentState.at < SENT_NOTICE_MS) {
      out.push(c.green(truncate(`${sentState.id} への答えを coordinator に送りました。coordinator が thread に伝えると、質問は回答済みになります`, W)));
    }
    const list = this.tabRows(all);
    if (!list.length) {
      out.push(c.gray(this.loading ? "読み込み中…" : !all.length ? "thread はまだありません" : `${this.tab}の thread はありません`));
    }
    if (list.length && !list.some((r) => r.thread.id === this.selected)) this.selected = list[0].thread.id;
    // 見出しと行を並べ、選んでいる行が見える範囲にずらす
    const items = [];
    let selStart = 0;
    let selEnd = 0;
    for (const group of GROUPS.filter((g) => tabOf(g) === this.tab)) {
      const mine = list.filter((r) => r.group === group);
      if (!mine.length) continue;
      items.push(`${this.color(GROUP_COLOR[group])("●")} ${c.gray(`${group} ${mine.length}`)}`);
      for (const r of mine) {
        const lines = this.rowLines(r, W, now);
        if (r.thread.id === this.selected) {
          selStart = items.length;
          selEnd = items.length + lines.length;
        }
        items.push(...lines);
      }
    }
    const listHeight = Math.max(1, height - out.length - 1);
    this.layout.listHeight = listHeight;
    if (selStart < this.listScroll) this.listScroll = Math.max(0, selStart - 1);
    if (selEnd > this.listScroll + listHeight) this.listScroll = selEnd - listHeight;
    this.listScroll = Math.max(0, Math.min(this.listScroll, Math.max(0, items.length - listHeight)));
    out.push(...items.slice(this.listScroll, this.listScroll + listHeight));
    while (out.length < height - 1) out.push("");
    out.push(c.gray(truncate("↑↓ 選ぶ  ←→ タブ  Enter 質問を開く  q 終わる", W)));
    return out;
  }

  rowLines({ thread, terminal, summary }, W, now) {
    const c = this.c;
    const selected = thread.id === this.selected;
    const since = Date.parse(thread.report?.at ?? thread.startedAt);
    const meta = [thread.model, contextLabel(thread.report?.contextTokens), Number.isNaN(since) ? "" : age(now - since)].filter(Boolean).join(" · ");
    const question = hasQuestion(thread);
    const sent = question && answerStateFor(this.answerState, thread)?.kind === "sent";
    const mark = question ? (sent ? "回答を送信済み" : "質問") : "";
    const lead = `${selected ? "›" : " "} ${thread.id} ${mark ? `${mark} ` : ""}`;
    let titleWidth = W - widthOf(lead) - widthOf(meta) - 2;
    const showMeta = titleWidth >= 12;
    if (!showMeta) titleWidth = W - widthOf(lead);
    const title = padEnd(thread.title ?? "", titleWidth);
    const dim = selected ? (s) => s : c.gray;
    const styledTitle = terminal === null ? dim(title) : selected ? c.bold(title) : title;
    const line1 = (selected ? c.cyan.bold("›") : " ") + " " + dim(thread.id) + " "
      + (mark ? `${sent ? c.green.bold(mark) : c.red.bold(mark)} ` : "")
      + styledTitle + (showMeta ? `  ${dim(meta)}` : "");
    // 質問があれば報告の要約より質問の一言を出す（mod と同じ）
    const note = question ? questionTitleOf(thread.question) : summary;
    const text = note ? truncate(note, W - 4) : "";
    const lines = note ? [line1, `    ${question ? text : dim(text)}`] : [line1];
    if (!selected) return lines;
    // 反転が行の途中で切れないよう、空白を足して W 桁にしてから行ごと包む（widthOf は色の印を数えない）。
    // chalk は包んだ文字列の中の文字色・太字の終わりの印を反転の終わりと別に扱うので、反転は行末まで続く
    return lines.map((l) => c[SELECTED_STYLE](l + " ".repeat(Math.max(0, W - widthOf(l)))));
  }

  detailLines(row, W, height, now) {
    const c = this.c;
    const { thread, terminal } = row;
    const d = this.detail;
    const question = hasQuestion(thread);
    if (question) d.sawQuestion = true;
    const kind = detailKindOf(thread, "question");
    const out = [];
    out.push(`${c.gray("Esc ←")} ${c.gray(thread.id)} ${terminal === null ? c.gray(truncate(thread.title ?? "", W - 12)) : c.bold(truncate(thread.title ?? "", W - 12))}`);
    if (d.sawQuestion && !question) {
      out.push(c.gray(truncate(`質問は回答済みになりました（threads/${thread.id}/questions/ に残っています）`, W)));
    }
    // 質問の文（無くなったら報告の要約。最後の報告のファイルを開くのは次の段）
    const text = kind === "question" ? thread.question : reportSummaryText(thread.report);
    const recommended = kind === "question" ? recommendedOf(text) : [];
    const cacheKey = `${kind}-${thread.id}-${textKey(text)}-${W}`;
    if (this.bodyCache.key !== cacheKey) this.bodyCache = { key: cacheKey, lines: renderMarkdown(text, W, recommended, c) };
    const panel = kind === "question" ? this.answerLines(thread, recommended, W) : { lines: [], caret: null };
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

  answerLines(thread, recommended, W) {
    const c = this.c;
    const d = this.detail;
    const state = answerStateFor(this.answerState, thread);
    const sending = state?.kind === "sending";
    const out = [c.gray("─".repeat(W))];
    // 選択肢（question.md の「### A: <案の名前>」）。推奨は「推奨」の印を付ける
    const chips = choicesOf(thread.question).map((ch) => {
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
    const status = this.bin === null
      ? c.red("回答欄から送るには coordinator を開き直してください（開き直すと、送り先のスクリプトの場所が project.json に書かれます）")
      : state === null ? c.gray(`Ctrl+S で、coordinator に「${thread.id} は …」として送ります`)
        : sending ? c.gray("送信中…（coordinator の入力欄に書きかけがあると、最大 1 分待ちます）")
          : state.kind === "sent" ? c.green("送りました。coordinator が thread に伝えると、質問は回答済みになります")
            : c.red(`送れませんでした: ${state.text}`);
    // 色の付いた行は、幅を超えた分を Ink（Text の truncate-end）が切り詰める
    out.push(status);
    return { lines: out, caret: sending ? null : { x: 2 + col, y: boxTop + (row - scroll) } };
  }
}
