// project の thread の一覧。中核の bin/open（herdr-mod/src/bin/open-list）が coordinator の右の pane に props { project: <project のフォルダ> } で開く。
// thread の記録（threads/<id>/thread.json・status.json・question.md）と hc の terminal の状態を合わせて、選んだタブの thread を見出しごとに並べる。
// 行を押すと、thread の質問か最後の報告をこの pane の中で開く（あなた待ち・行き詰まり・terminal の無い行）か、thread の画面を重ねて開く（ほかの行）。
// props に view: "umbrella" があれば、一覧ではなく umbrella の配下の進み具合（umbrella-view.js）を描く。中核の bin/overview（herdr-mod/src/bin/open-overview）が新しいタブに開く。

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { terminals, props, run, theme, readTextFile, openOverlay, home, watchFolder, exec } from "herdr";
import * as fs from "fs/promises";
import { GROUPS, TABS, threadIdsOf, threadOf, tabOf, tabColorOf, tabCountsOf, tabLabel, rowsOf, signatureOf, unreadThreadIds, threadsChanged, contextLabel, umbrellaLabel, rulesOf, POLICY_FILES, policyReposOf, readPolicyText, policyCount, policyLabel, age, hasQuestion, isQuestionPending, questionCount, questionTitleOf, questionLabel, opensDetail, detailKindOf, reportSummaryText, textKey } from "./state.js";
import { choicesOf, withChoice, answerLine, answerStateFor, submitNewlineAt, isSendingFor, answerDraftFor } from "./answer.js";
import { sectionsOf, inlineCodeRanges, recommendedOf, choiceHeadingRanges } from "./question-view.js";
import { UmbrellaOverview } from "./umbrella-view.js";

// 回答欄の答えを送る bin/answer の待ちの上限。hc send は coordinator の入力欄に人の書きかけがあると最大 60 秒待つので、余裕を足す
const ANSWER_TIMEOUT_MS = 150000;
// 回答欄から送れた後、一覧の上に「送りました」を出しておく時間
const SENT_NOTICE_MS = 20000;

// 見出しの印の色（theme() の色の名前）
const COLOR = {
  "許可待ち": "blocked",
  "エラー": "blocked",
  "あなた待ち": "blocked",
  "行き詰まり": "blocked",
  "作業中": "working",
  "待機中": "working",
  "未報告": "idle",
  "報告済み": "done",
  "停止": "dim",
};

export default class ProjectThreads extends View {
  init(_props, cx) {
    this.project = props()?.project ?? null;
    // 進み具合の pane は一覧の監視やタイマーを使わない（terminal の変化で threads/ を読み直す必要が無い）
    if (props()?.view === "umbrella" && this.project) {
      this.overview = new UmbrellaOverview(this.project);
      this.overview.start(cx);
      return;
    }
    this.threads = [];
    this.error = null;
    this.signature = null;
    this.loading = false;
    this.again = false;
    this.retrying = false;
    this.hovered = null;
    // 選んだタブ。threads/ を読み直しても変えない
    this.tab = TABS[0];
    // project.json の umbrella（bin/umbrella が書く）。ヘッダに出す
    this.umbrella = "";
    this.umbrellaError = null;
    // project が扱う repo ごとの、自律的にやってよいこと・確認すること（<repo>/.local/local-projects/ の
    // POLICY_FILES。state.js の policyPathOf）。ヘッダの「方針」で開閉する。全 project 共通の決まり（~/.config/local-projects/ の下）は出さない
    this.policies = [];
    this.policyError = null;
    this.policyOpen = false;
    // pane の中で開いている詳細。{ id: thread の id, want: "question" | "report"（user が選んだ側）, sawQuestion: 質問を出したか }。
    // null なら一覧を出す
    this.detail = null;
    // 詳細に出す最後の報告の写し（status.json の detail が指すファイル）。写しは書いた後に変わらないので、パスごとに 1 回読む
    this.reportText = { path: null, text: null, error: null };
    // 詳細に出している文を節に分けたもの（detailView）。id は文の textKey を含む
    this.parsed = { id: null, sections: [] };
    this.watchError = null;
    // 質問の画面の回答欄。⌘Enter（submit の secondary）で送る。複数行の入力欄では Enter も submit を呼ぶが、改行を入れるだけにする
    this.answerBox = TextareaState.new({ placeholder: "答え（選択肢のボタンで記号を入れ、補足を続けて書く）", rows: 3 });
    this.answerBox.set_auto_grow(3, 8);
    this.answerBox.on("submit", (e, cx) => {
      if (!e.secondary) return;
      // ⌘Enter もキャレットの位置に改行を入れてから submit を呼ぶので、その 1 文字だけを消してから送る。送れなかったときに
      // 入力欄に残る文にも改行を残さない。set_value ではなく選んで消すのは、キャレットの位置と編集の履歴を保つため
      const at = submitNewlineAt(this.answerBox.value(), this.answerBox.selected_range());
      if (at !== null) {
        this.answerBox.set_selected_range({ start: at, end: at + 1 });
        this.answerBox.replace("");
      }
      // 送信中の二度押しは sendAnswer が受けない
      this.sendAnswer(cx);
    });
    // 回答欄の文がどの thread への答えか。別の thread の質問を開いたら空にする（送信中か送れなかった答えがあればそれを戻す）
    this.answerFor = null;
    // 送信の状態。{ id, kind: "sending" | "sent" | "error", text, question: 送ったときの question.md の文, value: 送ろうとした回答欄の文 }。
    // その thread の質問の画面にだけ出す。どの行・画面に出すかは answerStateFor で決める
    this.answerState = null;
    // coordinator が使う bin/ のフォルダ（project.json の coordinator.bin。bin/open が書く）。無ければ回答欄から送れない
    this.bin = null;
    // 経過時間の表示を進める。umbrella の登録と方針の欄の書き換えはファイルを書くだけで terminal の変化を伴わないので、ここで読み直す
    cx.timer.every(30000, (cx) => {
      this.readUmbrella(cx);
      this.readPolicy(cx);
      cx.notify();
    });
    this.readUmbrella(cx);
    this.readPolicy(cx);
    this.watchThreads(cx);
  }

  // 報告の印は bin/report が置き、入力の hook が消す。質問は coordinator が Write で書き、回答済みにすると bin/close-question が
  // 移す。どちらも terminal の変化を伴わないことがある。bin/cleanup が thread のフォルダを .deleted/ へ移すのは
  // terminal を消した後なので、移動を terminal の変化では拾えない。threads/ を監視して読み直す
  watchThreads(cx) {
    if (!this.project) return;
    cx.spawn(async (cx) => {
      for (;;) {
        let changed;
        try {
          changed = await watchFolder(`${this.project}/threads`);
        } catch (e) {
          // 監視が止まると、質問の書き込みと片付けが次の terminal の変化（報告と入力のラベルを含む）まで一覧に出ない。黙って止めず一覧に出す
          this.watchError = String(e);
          cx.notify();
          return;
        }
        if (threadsChanged(this.project, changed)) this.reload(cx);
      }
    });
  }

  // 詳細に出す最後の報告の写しを読む。読み終えたら描き直す
  loadReportText(path, cx) {
    if (this.reportText.path === path) return;
    this.reportText = { path, text: null, error: null };
    cx.spawn(async (cx) => {
      let next;
      try {
        const text = await readTextFile(path);
        next = { path, text, error: text === null ? `${path} がありません` : null };
      } catch (e) {
        next = { path, text: null, error: String(e) };
      }
      // 読んでいる間に別の thread の詳細へ移っていたら捨てる
      if (this.reportText.path === path) this.reportText = next;
      cx.notify();
    });
  }

  readPolicy(cx) {
    if (!this.project) return;
    cx.spawn(async (cx) => {
      try {
        // 扱う repo は thread の worktrees.txt から知る。片付けた thread の記録も見る（片付けの後も同じ repo を扱うため）
        const texts = [];
        for (const dir of [`${this.project}/threads`, `${this.project}/threads/.deleted`]) {
          let ids = [];
          try {
            ids = (await fs.readdir(dir)).filter((name) => /^t\d+$/.test(name));
          } catch {
            continue; // thread をまだ起動していない・片付けていない project には無い
          }
          for (const id of ids) texts.push(await readTextFile(`${dir}/${id}/worktrees.txt`));
        }
        const policies = [];
        for (const repo of policyReposOf(this.project, texts)) {
          for (const { file, label } of POLICY_FILES) {
            policies.push({ repo, file, label, ...rulesOf(await readPolicyText(readTextFile, repo, file)) });
          }
        }
        this.policies = policies;
        this.policyError = null;
      } catch (e) {
        this.policyError = String(e);
      }
      cx.notify();
    });
  }

  readUmbrella(cx) {
    if (!this.project) return;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(`${this.project}/project.json`);
        const config = text === null ? null : JSON.parse(text);
        this.umbrella = config === null ? "" : umbrellaLabel(config);
        // 回答欄の送り先のスクリプトの場所も同じファイルにある。coordinator を開き直すと書かれるので、ここで読み直す
        this.bin = typeof config?.coordinator?.bin === "string" ? config.coordinator.bin : null;
        this.umbrellaError = null;
      } catch (e) {
        this.umbrellaError = String(e);
      }
      cx.notify();
    });
  }

  // 開いている質問への答えを、回答欄の文から 1 行にして bin/answer で coordinator に送る。coordinator が thread に伝えると
  // question.md が回答済みになり、watchFolder で読み直した一覧が「質問は回答済みになりました」と出す
  sendAnswer(cx) {
    const id = this.detail?.id;
    if (!id || isSendingFor(this.answerState, id)) return;
    const value = this.answerBox.value();
    const line = answerLine(id, value);
    if (line === null) {
      this.answerState = { id, kind: "error", text: "回答欄が空です" };
    } else if (this.bin === null) {
      this.answerState = { id, kind: "error", text: "coordinator を開き直してください（開き直すと、送り先のスクリプトの場所が project.json に書かれます）", value };
    } else {
      // user が読んで答えた質問の文。送れた後に question.md が次の問いへ書き直されたかを、これと比べて見分ける
      const question = this.threads.find((x) => x.id === id)?.question ?? null;
      // 送信中は入力欄を描かず、この value を読み取り専用で出す（isSendingFor）
      this.answerState = { id, kind: "sending", text: "", question, value };
      cx.spawn(async (cx) => {
        let next;
        try {
          const r = await exec("bash", [`${this.bin}/answer`, this.project, id, line], { timeout: ANSWER_TIMEOUT_MS });
          next = r.code === 0
            ? { id, kind: "sent", text: "", at: Date.now(), question }
            : { id, kind: "error", text: r.stderr.trim() || `bin/answer が終了コード ${r.code} で終わりました`, value };
        } catch (e) {
          next = { id, kind: "error", text: String(e), value };
        }
        if (next.kind === "sent") {
          // 送れた文は消す。送っている間に別の thread の質問へ移っていたら、そちらの回答欄には触らない
          if (this.answerFor === id) this.answerBox.set_value("");
          // 送れたらその質問の画面を閉じて一覧に戻る（user の希望）。送れたことは一覧の上の 1 行と行の印で示す。
          // 失敗したときは画面に留まり、理由を回答欄の下に出したままにする
          if (this.detail?.id === id) {
            this.detail = null;
            this.hovered = null;
          }
        }
        this.answerState = next;
        cx.notify();
      });
    }
    cx.notify();
  }

  // threads/ を読み直す。読んでいる間に次の変化が来たら、終わってからもう一度読む
  reload(cx) {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    cx.spawn(async (cx) => {
      do {
        this.again = false;
        try {
          this.threads = await this.read();
          this.error = null;
        } catch (e) {
          this.error = String(e);
        }
      } while (this.again);
      this.loading = false;
      cx.notify();
    });
  }

  async read() {
    const dir = `${this.project}/threads`;
    const threads = [];
    // 読む規則（どの id を読むか・thread.json の無い thread を出さないか）は state.js の threadIdsOf・threadOf。pj ls も同じものを使う
    for (const id of threadIdsOf(await fs.readdir(dir))) {
      const thread = threadOf({
        thread: await readTextFile(`${dir}/${id}/thread.json`),
        status: await readTextFile(`${dir}/${id}/status.json`),
        question: await readTextFile(`${dir}/${id}/question.md`),
        current: await readTextFile(`${dir}/${id}/report-current`),
      });
      if (thread !== null) threads.push(thread);
    }
    return threads;
  }

  render(cx) {
    const t = theme();
    const frame = () => v_flex().size_full().min_h(0).bg(t.surface).text_size(13).text_color(t.foreground);
    if (!this.project) return frame().p(12).text_color(t.muted).child("props に project（project のフォルダ）がありません");
    if (this.overview) return this.overview.render(cx, t);

    // thread の起動・停止は terminal の増減を、報告と追加の依頼は写しのラベルの変化を伴うので、それをきっかけに読み直す。
    // 報告と追加の依頼は watchThreads も拾う
    const all = terminals();
    const signature = signatureOf(this.project, all);
    if (signature !== this.signature) {
      this.signature = signature;
      this.reload(cx);
    }
    // thread.json の書き込みは terminal の変化を伴わないので、記録の無い thread の terminal があるうちは時間をおいて読み直す
    if (!this.loading && !this.retrying && unreadThreadIds(this.project, all, this.threads).length) {
      this.retrying = true;
      cx.timer.after(1000, (cx) => {
        this.retrying = false;
        this.reload(cx);
      });
    }

    const now = Date.now();
    const rows = rowsOf(this.threads, all);

    const button = (id, label, onClick) => div()
      .id(id)
      .flex_none()
      .px(6)
      .h(20)
      .flex()
      .items_center()
      .rounded(4)
      .text_size(11)
      .text_color(t.muted)
      .bg(t.raised)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(label);

    const peek = (terminal) => run("terminal.peek", { terminal: terminal.address });
    const openDetail = (thread, cx) => {
      this.detail = { id: thread.id, want: "question", sawQuestion: false };
      // 同じ thread を開き直したときは、書きかけの答えを残す。別の thread から戻ったときは、送信中か送れなかった答えを戻す
      if (this.answerFor !== thread.id) {
        const draft = answerDraftFor(this.answerState, thread.id);
        this.answerBox.set_value(draft);
        // 複数行の入力欄の set_value はキャレットを先頭に戻すので、続けて打てるよう末尾に置く
        if (draft !== "") this.answerBox.set_selected_range({ start: draft.length, end: draft.length });
        this.answerFor = thread.id;
      }
      // 行が描かれなくなると離れた知らせが来ないので、一覧に戻ったときにボタンが出たままにならないよう外す
      this.hovered = null;
      cx.notify();
    };

    const row = ({ thread, terminal, group, summary }) => {
      const since = Date.parse(thread.report?.at ?? thread.startedAt);
      // 止まった thread にも出す。続きを同じ thread に頼むかの手がかりになる
      const meta = [thread.model, contextLabel(thread.report?.contextTokens), age(now - since)].filter(Boolean).join(" · ");
      const hovered = this.hovered === thread.id && terminal !== null;
      const detailFirst = opensDetail(group, terminal);
      const question = hasQuestion(thread);
      // 回答欄から答えを送ったが、coordinator が thread に伝えて質問を回答済みにする前の行。question.md が次の問いに
      // 書き直されたら「質問」に戻す
      const answerSent = question && answerStateFor(this.answerState, thread)?.kind === "sent";
      // 質問があれば、報告の要約より質問の一言を出す（user が答えるのは質問のほう）
      const note = question ? questionTitleOf(thread.question) : summary;
      return v_flex()
        .id(`thread-${thread.id}`)
        .flex_none()
        .px(8)
        .py(6)
        .gap(3)
        .rounded(8)
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = thread.id;
          else if (this.hovered === thread.id) this.hovered = null;
          cx.notify();
        })
        .when(detailFirst || terminal !== null, (el) => el.cursor_pointer().on_click((_e, cx) => {
          if (detailFirst) openDetail(thread, cx);
          else peek(terminal);
        }))
        .child(h_flex().gap(6).items_center()
          .child(div().flex_none().text_color(t.dim).child(thread.id))
          .when(question, (el) => el.child(div().flex_none().text_size(11).font_semibold()
            .text_color(answerSent ? t.ansi2 : t.blocked).child(answerSent ? "回答を送信済み" : "質問")))
          // 報告から coordinator が質問を書くまでの行。まだ答えるものが無いので、質問の赤でなく目立たない色にする
          .when(isQuestionPending({ thread, group }), (el) => el.child(div().flex_none().text_size(11).font_semibold()
            .text_color(t.muted).child("質問を準備中")))
          .child(div().flex_1().min_w(0).truncate().text_color(terminal === null ? t.muted : t.foreground).child(thread.title))
          .when(hovered, (el) => el
            // 押したときに開かなかった側（画面か詳細）を、ボタンで開けるようにする
            .child(detailFirst
              ? button(`peek-${thread.id}`, "画面", () => peek(terminal))
              : button(`detail-${thread.id}`, "詳細", (cx) => openDetail(thread, cx)))
            .child(button(`keep-${thread.id}`, "タブで開く", () => run("terminal.keep", { terminal: terminal.address, place: "tab" })))
            .child(button(`kill-${thread.id}`, "停止", () => openOverlay({
              mod: "confirm",
              kind: "dialog",
              props: {
                title: `${thread.id} を停止しますか`,
                detail: "thread の claude を終わらせます。coordinator に続きを頼めば、同じ会話から再開します。",
                command: { name: "terminal.kill", args: { terminal: terminal.address } },
              },
            }))))
          .when(!hovered, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(meta))))
        .when(Boolean(note), (el) => el.child(div().text_size(12).text_color(question ? t.foreground : t.muted).child(note)));
    };

    const counts = tabCountsOf(rows);
    // タブは行の題名（13）より大きくして見出しとして読ませ、タブごとの色で塗り分ける。
    // 選んだタブは色を薄く敷いて枠を付け、選んでいないタブは文字の色だけにする。0 件のタブは控えめにする
    const tabBar = h_flex().flex_none().flex_wrap().px(8).pb(6).gap(4).items_center()
      .children(TABS.map((tab) => {
        const on = this.tab === tab;
        const color = t[tabColorOf(tab)];
        return h_flex().id(`tab-${tab}`).h(30).px(10).flex_none().items_center().rounded(7)
          .border(1).border_color(on ? color : t.surface)
          .text_size(14).font_semibold().bg(on ? color + "26" : t.surface)
          .text_color(on || counts[tab] > 0 ? color : t.dim)
          .cursor_pointer()
          .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => {
            this.tab = tab;
            cx.notify();
          })
          .child(div().child(tabLabel(tab, counts[tab])));
      }));

    const section = (group) => {
      const mine = rows.filter((r) => r.group === group);
      if (!mine.length) return [];
      return [
        h_flex().flex_none().px(8).pt(10).pb(2).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(div().size(7).flex_none().rounded(4).bg(t[COLOR[group]]))
          .child(div().child(group))
          .child(div().child(String(mine.length))),
        ...mine.map(row),
      ];
    };

    // 方針の欄。開いたときだけ出す。長くなっても一覧を押し出しきらないよう、高さを抑えてスクロールさせる
    const policyItems = (label, color, items) => items.length ? [
      div().flex_none().pt(4).text_size(11).text_color(color).child(label),
      ...items.map((item) => h_flex().flex_none().gap(6).items_start().text_size(12).text_color(t.foreground)
        .child(div().flex_none().text_color(t.dim).child("・"))
        .child(div().flex_1().min_w(0).child(item))),
    ] : [];
    const policyTotal = policyCount(this.policies);
    const tilde = (path) => (path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
    const policyPanel = () => v_flex().id("policy").flex_none().max_h(220).mx(8).mb(6).px(8).py(6).gap(2).rounded(6).bg(t.raised)
      .overflow_y_scrollbar()
      .children(this.policyError !== null
        ? [div().text_size(12).text_color(t.blocked).child(`方針を読めません: ${this.policyError}`)]
        : this.policies.flatMap((p, i) => [
          h_flex().flex_none().pt(i ? 8 : 0).gap(6).items_center()
            .child(div().flex_none().text_size(11.5).font_semibold().text_color(t.muted).child(`${p.repo.split("/").pop()} の ${p.label}`))
            .when(p.allow.length + p.confirm.length === 0, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
              .child(`未設定（${tilde(p.repo)}/.local/local-projects/${p.file}）`))),
          ...policyItems("やってよい", t.ansi2, p.allow),
          ...policyItems("確認する", t.blocked, p.confirm),
        ]));

    // pane の中で開いた詳細。質問か最後の報告の写しを Markdown で描き、長ければこの中でスクロールする。
    // 一覧のタブと行の代わりに出し、「← 一覧」で戻る。片付けで thread が消えたら一覧に戻す
    const detailRow = this.detail === null ? null : rows.find((r) => r.thread.id === this.detail.id) ?? null;
    if (detailRow === null) this.detail = null;
    const pill = (id, label, on, onClick) => div().id(id).flex_none().px(8).h(22).flex().items_center().rounded(5)
      .text_size(12).font_semibold().text_color(on ? t.foreground : t.dim).bg(on ? t.raised : t.surface)
      .when(!on, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => {
        onClick();
        cx.notify();
      }))
      .child(label);
    // インラインコードには TextView が theme の hover の色を敷くが、暗い theme では地とほとんど変わらないので、
    // 文字の色を薄く重ねた背景を塗り足す（inlineCodeRanges の注記）
    const markdown = (id, source, codeRanges) => codeRanges
      .reduce((view, r) => view.highlight_range(r.start, r.end, t.foreground + "26"), TextView.markdown(id, source).selectable());
    const detailView = ({ thread, terminal }) => {
      const d = this.detail;
      const question = hasQuestion(thread);
      if (question) d.sawQuestion = true;
      const report = typeof thread.report?.detail === "string";
      const kind = detailKindOf(thread, d.want);
      if (kind === "report") this.loadReportText(thread.report.detail, cx);
      const text = kind === "question" ? thread.question
        : kind === "report" ? (this.reportText.path === thread.report.detail ? this.reportText.text : null)
          : reportSummaryText(thread.report);
      const error = kind === "report" && this.reportText.path === thread.report.detail ? this.reportText.error : null;
      const textId = text === null ? null : `${kind}-${thread.id}-${textKey(text)}`;
      // 節の分け方とインラインコードの位置は、文が変わったときだけ求める。描き直しのたびに求めると、長い文書では mod の描画の時間の上限に当たる
      if (textId !== null && this.parsed.id !== textId) {
        // 推奨の印は質問にだけ付ける（報告の「## 推奨」は答える選択肢ではない）
        const recommended = kind === "question" ? recommendedOf(text) : [];
        this.parsed = {
          id: textId,
          recommended,
          sections: sectionsOf(text).map((s) => ({
            ...s,
            headingCode: s.heading === null ? [] : inlineCodeRanges(s.heading),
            bodyCode: inlineCodeRanges(s.body),
            bodyRecommended: choiceHeadingRanges(s.body, recommended),
          })),
        };
      }
      const reportLabel = thread.report ? `最後の報告（${thread.report.status}）` : "最後の報告";
      return [
        h_flex().flex_none().h(31).px(8).gap(6).items_center().border_t(1).border_color(t.raised)
          .child(button("detail-back", "← 一覧", (cx) => {
            this.detail = null;
            cx.notify();
          }))
          .child(div().flex_none().text_color(t.dim).child(thread.id))
          .child(div().flex_1().min_w(0).truncate().text_color(terminal === null ? t.muted : t.foreground).child(thread.title))
          .when(terminal !== null, (el) => el.child(button("detail-peek", "画面", () => peek(terminal)))),
        h_flex().flex_none().px(8).pb(4).gap(4).items_center()
          .when(question, (el) => el.child(pill("detail-question", "質問", kind === "question", () => { d.want = "question"; })))
          .when(report || !question, (el) => el.child(pill("detail-report", reportLabel, kind !== "question", () => { d.want = "report"; })))
          .when(thread.report?.at !== undefined && kind !== "question", (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
            .child(age(now - Date.parse(thread.report.at))))),
        ...(d.sawQuestion && !question
          ? [div().flex_none().px(12).pb(4).text_size(12).text_color(t.muted).child(`質問は回答済みになりました（threads/${thread.id}/questions/ に残っています）`)]
          : []),
        ...(error !== null ? [div().flex_none().px(12).pb(4).text_size(12).text_color(t.blocked).child(`報告の詳細を読めません: ${error}`)] : []),
        v_flex().id("detail-body").flex_1().min_h(0).overflow_y_scrollbar()
          .child(text === null
            ? div().px(12).py(6).text_color(t.muted).child(error === null ? "読み込み中…" : "")
            // 「#」「##」の見出しは節ごとに分け、下に線を引いた枠で描く（TextView の見出しには線を引く手段が無い）。
            // 見出しと本文は別の TextView になるので、節をまたいだ選択はできない。
            // 本文は一覧の 13px では長い質問が読みにくく、15px では実機で大きすぎたので 14px にする（見出しは TextView が本文の倍率で描くので一緒に変わる）
            : v_flex().px(12).pt(4).pb(16).text_size(14).children(this.parsed.sections.map((s, i) => {
              const key = `${textId}-${i}`;
              return v_flex().flex_none()
                .when(s.heading !== null, (el) => el.child(div().pt(i === 0 ? 0 : 22).pb(10)
                  .child(div().pb(5).border_b(1).border_color(t.border).child(markdown(`${key}-h`, s.heading, s.headingCode)))))
                .when(s.body !== "", (el) => el.child(s.bodyRecommended
                  // 推奨の選択肢の見出しに accent の色を薄く敷く
                  .reduce((view, r) => view.highlight_range(r.start, r.end, t.accent + "33"), markdown(`${key}-b`, s.body, s.bodyCode))));
            }))),
        ...(kind === "question" ? [answerPanel(thread, text === null ? [] : this.parsed.recommended)] : []),
      ];
    };
    // 質問の下の回答欄。選択肢のボタンは回答欄の先頭に記号を入れ、⌘Enter か「送る」で coordinator に
    // 「<id> は <答え>（一覧の回答欄から）」の 1 行を送る
    // recommended は「## 推奨」が勧める選択肢の記号（recommendedOf）
    const answerPanel = (thread, recommended) => {
      const state = answerStateFor(this.answerState, thread);
      const sending = state?.kind === "sending";
      const [statusColor, statusText] = this.bin === null
        ? [t.blocked, "回答欄から送るには coordinator を開き直してください（開き直すと、送り先のスクリプトの場所が project.json に書かれます）"]
        : state === null ? [t.dim, `⌘Enter か「送る」で、coordinator に「${thread.id} は …」として送ります`]
          : sending ? [t.muted, "送信中…（coordinator の入力欄に書きかけがあると、最大 1 分待ちます）"]
            : state.kind === "sent" ? [t.ansi2, "送りました。coordinator が thread に伝えると、質問は回答済みになります"]
              : [t.blocked, `送れませんでした: ${state.text}`];
      const choices = choicesOf(thread.question);
      // 送信中は入力欄を描かず、送った文を薄く読み取り専用で出す（isSendingFor の注記）。入力欄の状態は消さないので、
      // 送れなかったら同じ文のまま入力欄に戻る。高さは入力欄の 3 行に近づけ、送信中に画面が跳ねないようにする
      const sendingText = sending
        ? v_flex().id("answer-sending").w_full().min_h(54).opacity(0.6).text_color(t.muted).cursor_not_allowed()
          .children((state.value ?? "").split("\n").map((line, i) => div().id(`answer-sending-${i}`).min_h(18).child(line)))
        : null;
      return v_flex().id("answer").flex_none().px(8).pt(6).pb(8).gap(6).border_t(1).border_color(t.raised)
        .when(choices.length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).items_center()
          .children(choices.map((c) => div().id(`choice-${c.key}`).flex_none().max_w(280).px(6).h(22).flex().items_center().rounded(4)
            .text_size(12).text_color(sending ? t.dim : t.foreground).bg(t.raised)
            .when(!sending, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                const value = withChoice(this.answerBox.value(), c.key);
                this.answerBox.set_value(value);
                // 複数行の入力欄の set_value はキャレットを先頭に戻すので、補足を続けて打てるよう末尾に置く（位置は UTF-16 の単位で、
                // JS の文字列の length と同じ）
                this.answerBox.set_selected_range({ start: value.length, end: value.length });
                this.answerBox.focus();
                cx.notify();
              }))
            // 推奨の選択肢は枠を accent の色にし、名前の後ろに「推奨」と出す。名前が長くても「推奨」は切らない
            .when(recommended.includes(c.key), (el) => el.gap(6).border(1).border_color(t.accent))
            .child(div().min_w(0).truncate().child(`${c.key}: ${c.name}`))
            .when(recommended.includes(c.key), (el) => el.child(div().flex_none().text_size(11).font_semibold()
              .text_color(sending ? t.dim : t.accent).child("推奨")))))))
        .child(sendingText ?? Textarea.new(this.answerBox))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).text_size(11.5).text_color(statusColor).child(statusText))
          .child(div().id("answer-send").flex_none().px(10).h(24).flex().items_center().rounded(5)
            .text_size(12).font_semibold()
            .text_color(sending || this.bin === null ? t.dim : t.foreground).bg(t.raised)
            .when(!sending && this.bin !== null, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.sendAnswer(cx)))
            .child(sending ? "送信中…" : "送る")));
    };
    // 回答欄から送れた直後に一覧に戻ったとき、送れたことを一覧の上に出す。消すのは 30 秒ごとの描き直しか、一覧が読み直されたとき。
    // 文の後半は「送った質問がまだ残っている」ことを言うので、question.md が次の問いに書き直されるか回答済みになったら出さない
    const sentState = answerStateFor(this.answerState, this.threads.find((x) => x.id === this.answerState?.id));
    const sentNotice = sentState?.kind === "sent" && now - sentState.at < SENT_NOTICE_MS ? sentState.id : null;
    const listView = () => [
      tabBar,
      ...(sentNotice !== null ? [div().id("answer-sent").flex_none().px(12).pb(4).text_size(12).text_color(t.ansi2)
        .child(`${sentNotice} への答えを coordinator に送りました。coordinator が thread に伝えると、質問は回答済みになります`)] : []),
      ...(this.error !== null ? [div().flex_none().px(12).py(6).text_size(12).text_color(t.blocked).child(`threads を読めません: ${this.error}`)] : []),
      ...(this.error === null && !rows.length ? [div().px(12).py(6).text_color(t.muted).child("thread はまだありません")] : []),
      ...(rows.length > 0 && counts[this.tab] === 0 ? [div().px(12).py(6).text_color(t.muted).child(`${this.tab}の thread はありません`)] : []),
      v_flex().id("thread-list").flex_1().min_h(0).px(4).pb(12).overflow_y_scrollbar()
        .children(GROUPS.filter((group) => tabOf(group) === this.tab).flatMap(section)),
    ];
    const openQuestions = questionCount(this.threads);

    return frame()
      .child(h_flex().flex_none().h(31).px(12).gap(8).items_center().text_size(11.5).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(`Threads · ${this.project.split("/").pop()}`))
        // 未回答の質問の数。押すと要対応のタブの一覧に戻る
        .when(openQuestions > 0, (el) => el.child(div().id("question-count").flex_none().px(6).h(20).flex().items_center().rounded(4)
          .font_semibold().text_color(t.blocked).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.tab = "要対応";
            this.detail = null;
            cx.notify();
          })
          .child(questionLabel(openQuestions))))
        .child(div().id("policy-toggle").flex_none().px(6).h(20).flex().items_center().rounded(4)
          .text_color(policyTotal > 0 ? t.muted : t.dim).when(this.policyOpen, (el) => el.bg(t.raised))
          .cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => {
            this.policyOpen = !this.policyOpen;
            // 開くときは書き換えた直後でも出るよう読み直す
            if (this.policyOpen) this.readPolicy(cx);
            cx.notify();
          })
          .child(`${policyLabel(policyTotal)} ${this.policyOpen ? "▾" : "▸"}`))
        .child(div().flex_none().child(String(rows.length))))
      .when(this.policyOpen, (el) => el.child(policyPanel()))
      .when(this.umbrella !== "", (el) => el.child(div().flex_none().px(12).pb(4).truncate().text_size(11.5).text_color(t.muted).child(this.umbrella)))
      .when(this.umbrellaError !== null, (el) => el.child(div().flex_none().px(12).pb(4).text_size(12).text_color(t.blocked).child(`project.json を読めません: ${this.umbrellaError}`)))
      .when(this.watchError !== null, (el) => el.child(div().flex_none().px(12).pb(4).text_size(12).text_color(t.blocked)
        .child(`threads/ を監視できません（質問の書き込みと片付けは、次の thread の報告か terminal の変化まで出ません）: ${this.watchError}`)))
      .children(detailRow !== null ? detailView(detailRow) : listView());
  }
}
