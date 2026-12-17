// umbrella の配下の進み具合の pane。一覧の mod を props { project, view: "umbrella" } で開くと、main.js がこちらに描画を任せる。
// GitHub は呼ばない。coordinator が /pj-threads:overview（bin/overview → bin/umbrella-status）で <project>/umbrella/ に書いた
// status.json を読み、そのフォルダの変化で読み直す。
import { div, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { readTextFile, watchFolder, exec } from "herdr";
import { countsOf, bandsOf, graphOf, waitingOn, labelOf, bodyFileOf, REF_LABEL, CARD_W, CARD_H } from "./umbrella-model.js";

// 詳細の欄の幅。境目のドラッグで変え、localStorage に覚える。既定は、本文の表やコードブロックが折り返さずに読める程度にする
const DETAIL_W = 560, DETAIL_MIN = 320, DETAIL_MAX = 1400;
// 詳細の欄を並べても、図と一覧に残す幅。pane がこれと詳細の幅の和より狭ければ、詳細を図と入れ替えて出す
const MAIN_MIN = 360;
const WIDTH_KEY = "umbrella.detailWidth";
// 引けなかった参照を上の欄に並べる数。残りは件数だけ出す（詳細の「待ち」「積む先」「子」にも出る）
const UNRESOLVED_SHOWN = 5;

export class UmbrellaOverview {
  constructor(project) {
    this.project = project;
    this.dir = `${project}/umbrella`;
    this.status = null;
    this.error = null;
    this.watchError = null;
    this.view = "list";
    this.selected = null;
    // 詳細の本文。{ key, text, error }
    this.body = null;
    this.width = null;
    this.detailWidth = Number(localStorage.getItem(WIDTH_KEY)) || DETAIL_W;
    // 境目をドラッグしている間の { x: 押した位置, width: 押したときの幅 }
    this.drag = null;
  }

  // pane の幅が分かっていれば、図と一覧に MAIN_MIN を残す
  clampDetail(w) {
    const max = this.width === null ? DETAIL_MAX : Math.min(DETAIL_MAX, this.width - MAIN_MIN);
    return Math.round(Math.max(DETAIL_MIN, Math.min(max, w)));
  }

  endDrag() {
    this.drag = null;
    localStorage.setItem(WIDTH_KEY, String(this.detailWidth));
  }

  start(cx) {
    this.load(cx);
    this.watch(cx);
    // 監視は herdr が回収することがある（d.ts「Idle watches may be reclaimed」）。取りこぼしても 30 秒で追いつき、
    // 止まった監視（一度も取得していなくてフォルダが無かったときなど）はかけ直す
    cx.timer.every(30000, (cx) => {
      this.load(cx);
      if (this.watchError !== null) { this.watchError = null; this.watch(cx); }
    });
  }

  watch(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        let changed;
        try {
          changed = await watchFolder(this.dir);
        } catch (e) {
          this.watchError = String(e);
          cx.notify();
          return;
        }
        if (changed.some((p) => p === this.dir || p.endsWith("/status.json"))) this.load(cx);
      }
    });
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(`${this.dir}/status.json`);
        if (text === null) { this.status = null; this.error = null; cx.notify(); return; }
        const status = JSON.parse(text);
        if (this.status?.fetchedAt === status.fetchedAt) return;
        this.status = status;
        this.error = null;
        // 開いていた詳細は、取り直した本文で読み直す
        if (this.selected) { this.body = null; this.loadBody(this.selected, cx); }
      } catch (e) {
        this.error = String(e);
      }
      cx.notify();
    });
  }

  select(key, cx) {
    this.selected = key;
    this.loadBody(key, cx);
    cx.notify();
  }

  loadBody(key, cx) {
    if (this.body?.key === key) return;
    if (!this.status.issues[key]?.inTree) { this.body = { key, text: null, error: null }; return; }
    this.body = { key, text: null, error: null, loading: true };
    cx.spawn(async (cx) => {
      let next;
      try {
        const text = await readTextFile(`${this.dir}/bodies/${bodyFileOf(key)}`);
        next = { key, text, error: text === null ? "本文の写しがありません（取り直すと出ます）" : null };
      } catch (e) {
        next = { key, text: null, error: String(e) };
      }
      if (this.body?.key === key) this.body = next;
      cx.notify();
    });
  }

  open(url) {
    exec("open", [url]).then((r) => { if (r.code !== 0) console.log(`open failed: ${r.stderr}`); });
  }

  // ---- 部品 ----

  colorOf(it, t) {
    if (!it) return t.dim;
    if (it.pr && it.state === "CLOSED") return t.dim;
    if (it.state !== "OPEN") return t.done;
    if (it.pr) return t.working;
    if (it.progress === "active") return t.working;
    return waitingOn(this.status, it).length ? t.blocked : t.idle;
  }

  progressLabel(it) {
    if (!it) return "";
    if (it.pr) return it.state === "MERGED" ? "マージ済み" : it.state === "CLOSED" ? "マージせずに閉じた" : it.draft ? "draft" : "open";
    if (it.state !== "OPEN") return it.stateReason === "NOT_PLANNED" ? "完了（not planned）" : "完了";
    if (it.progress === "active") return "着手中";
    return waitingOn(this.status, it).length ? "待ち" : "未着手";
  }

  // 番号のチップ。押すとその issue の詳細を出す。閉じた issue は薄く ✓、マージせずに閉じた PR は ✕ を付ける。
  // 引けなかった番号は詳細が無いので押せない
  ref(key, t, id) {
    const it = this.status.issues[key];
    if (!it) return div().id(id).flex_none().px(5).text_color(t.blocked).child(`${labelOf(this.status, key)}（引けない）`);
    const closed = it.state !== "OPEN";
    return div().id(id).flex_none().px(5).rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
      .text_color(closed ? t.dim : this.colorOf(it, t))
      .on_click((_e, cx) => { cx.stop_propagation(); this.select(key, cx); })
      .child(`${labelOf(this.status, key)}${!closed ? "" : it.pr && it.state === "CLOSED" ? "✕" : "✓"}`);
  }

  depLine(label, keys, t, idPrefix) {
    return h_flex().flex_wrap().gap(2).items_center().text_size(11.5)
      .child(div().flex_none().text_color(t.dim).child(label))
      .children(keys.map((k, i) => this.ref(k, t, `${idPrefix}-${i}`)));
  }

  card(it, t, { width = CARD_W, height = null, idPrefix = "card" } = {}) {
    const color = this.colorOf(it, t), chosen = this.selected === it.key;
    const waits = (it.blockedBy ?? []).map((b) => b.key);
    return v_flex().id(`${idPrefix}-${it.key}`).w(width).when(height !== null, (e) => e.h(height)).flex_none().px(8).py(5).gap(2)
      .rounded(6).border_1().border_color(chosen ? t.accent : t.border)
      .bg(chosen ? t.selected : t.raised).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.select(it.key, cx))
      .child(h_flex().gap(6).items_center().text_size(11.5)
        .child(div().flex_none().w(8).h(8).rounded(4).bg(color))
        .child(div().flex_none().text_color(t.muted).child(labelOf(this.status, it.key)))
        .child(div().flex_none().text_color(color).child(this.progressLabel(it)))
        .when(it.active?.length > 0, (e) => e.child(div().min_w(0).truncate().text_color(t.dim).child(it.active.join(" · ")))))
      .child(div().truncate().text_size(12.5).child(it.title))
      .when(height === null && it.state === "OPEN" && waits.length > 0, (e) => e.child(this.depLine("待ち", waits, t, `${idPrefix}-w-${it.key}`)))
      .when(height === null && it.state === "OPEN" && it.stackedOn?.length > 0, (e) => e.child(this.depLine("積む", it.stackedOn, t, `${idPrefix}-s-${it.key}`)))
      // 依存の図のカードは帯に入っていないので、どの機能の issue かを親の番号と題名で出す
      .when(height !== null, (e) => e.child(this.parentLine(it, t, `${idPrefix}-p-${it.key}`)));
  }

  // 親が umbrella なら「umbrella 直下」、木の外（依存の先として取っただけ）なら「木の外」。
  // 親の題名は devflow の段の接頭辞（Feature: など）を落として短くする。別の repo の親は labelOf が repo 名を付ける
  parentLine(it, t, id) {
    const s = this.status;
    const muted = (text) => div().truncate().text_size(11).text_color(t.dim).child(text);
    if (!it.inTree) return muted("umbrella の木の外");
    if (it.parent === s.root) return muted("umbrella 直下");
    const parent = s.issues[it.parent];
    return h_flex().id(id).min_w(0).gap(4).items_center().text_size(11).text_color(t.muted).cursor_pointer()
      .hover((x) => x.text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); this.select(it.parent, cx); })
      .child(div().flex_none().child(`⤷ ${labelOf(s, it.parent)}`))
      .child(div().min_w(0).truncate().child((parent?.title ?? "").replace(/^(Epic|Feature|Slice|Design|Research|Spike|Task|Dig):\s*/, "")));
  }

  bar(c, t) {
    // 幅は割合で分ける。flex_grow に件数を渡すと 0 件の色が消える
    const seg = (n, color) => div().h_full().flex_grow(n).flex_shrink(1).flex_basis(0).bg(color);
    return h_flex().h(8).w_full().rounded(4).overflow_hidden().bg(t.border)
      .when(c.done > 0, (e) => e.child(seg(c.done, t.done)))
      .when(c.active > 0, (e) => e.child(seg(c.active, t.working)))
      .when(c.todo > 0, (e) => e.child(seg(c.todo, t.idle)));
  }

  unresolvedText(list) {
    const s = this.status;
    const shown = list.slice(0, UNRESOLVED_SHOWN).map((u) => `${labelOf(s, u.from)} の ${REF_LABEL[u.kind]} → ${u.key === null ? "番号は不明" : labelOf(s, u.key)}`);
    return `引けない参照 ${list.length} 件: ${shown.join("、")}${list.length > shown.length ? `、ほか ${list.length - shown.length} 件` : ""}`;
  }

  countsText(c) {
    return `完了 ${c.done} ・ 着手中 ${c.active} ・ 未着手 ${c.todo}${c.waiting ? `（うち待ち ${c.waiting}）` : ""} ／ ${c.total} 件`;
  }

  // ---- 「一覧」 ----

  listView(t) {
    const bands = bandsOf(this.status);
    return v_flex().id("umbrella-list").flex_1().min_h(0).px(12).pb(16).gap(14).overflow_y_scrollbar()
      .children(bands.map((b, bi) => {
        const done = b.items.filter((it) => it.state !== "OPEN"), open = b.items.filter((it) => it.state === "OPEN");
        return v_flex().gap(6)
          .child(h_flex().id(`band-${bi}`).gap(8).items_center().pt(6).border_t(1).border_color(t.border)
            .when(b.issue !== null, (e) => e.cursor_pointer().on_click((_e, cx) => this.select(b.key, cx)))
            .child(div().flex_none().text_size(12).text_color(t.muted).child(b.issue ? labelOf(this.status, b.key) : ""))
            .child(div().flex_1().min_w(0).truncate().font_semibold().child(b.issue ? b.issue.title : "直下の issue"))
            .child(div().flex_none().text_size(12).text_color(b.counts.done === b.counts.total ? t.done : t.muted)
              .child(`${b.counts.done === b.counts.total ? "✓ " : ""}${b.counts.done}/${b.counts.total}`)))
          .when(done.length > 0, (e) => e.child(h_flex().flex_wrap().gap(4)
            .children(done.map((it) => div().id(`done-${it.key}`).flex_none().px(6).py(1).rounded(4).text_size(11.5)
              .bg(this.selected === it.key ? t.selected : t.raised).text_color(t.done).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.select(it.key, cx))
              .child(`✓ ${labelOf(this.status, it.key)}`)))))
          .when(open.length > 0, (e) => e.child(h_flex().flex_wrap().gap(8).children(open.map((it) => this.card(it, t, { width: 280 })))));
      }));
  }

  // ---- 「依存の図」 ----

  graphView(t) {
    const g = graphOf(this.status);
    const focus = this.selected;
    const touches = (l) => focus !== null && (l.from === focus || l.to === focus);
    const layer = (el) => el.absolute().top(0).left(0).size_full();
    const paths = g.lines.map((l) => {
      const color = l.kind === "stacked" ? t.ansi4 : l.kind === "depends" ? t.muted : t.blocked;
      const width = touches(l) ? 2.5 : 1.5;
      const mid = (l.x1 + l.x2) / 2;
      let line = PathBuilder.stroke(width);
      if (l.kind === "stacked") line = line.dash_array([5, 4]);
      line = line.move_to(l.x1, l.y1).cubic_bezier_to(l.x2 - 6, l.y2, mid, l.y1, mid, l.y2).build();
      const head = PathBuilder.fill().add_polygon([[l.x2, l.y2], [l.x2 - 8, l.y2 - 4], [l.x2 - 8, l.y2 + 4]], true).build();
      const c = focus !== null && !touches(l) ? t.border : color;
      return [layer(window.paint_path(line, c)), layer(window.paint_path(head, c))];
    }).flat();
    const canvas = div().flex_none().relative().w(Math.max(g.width, 1)).h(Math.max(g.height, 1))
      .children(paths)
      .children(g.nodes.map((n) => this.card(this.status.issues[n.key], t, { height: CARD_H, idPrefix: "node" })
        .absolute().left(n.x).top(n.y)));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(12).pb(6).gap(14).text_size(11.5).text_color(t.muted)
        .child(div().text_color(t.blocked).child("━▶ 待ち（Blocked by）"))
        .child(div().text_color(t.ansi4).child("┅▶ 積む（Stacked on）"))
        .child(div().child("━▶ 依存（機能の ## 依存）"))
        .child(div().text_color(t.dim).child("閉じた先は描かない")))
      .child(g.nodes.length
        ? div().id("umbrella-graph").flex_1().min_h(0).overflow_scroll().child(canvas)
        : div().px(12).py(6).text_color(t.muted).child("未完了の issue どうしの依存はありません"))
      .when(g.isolated.length > 0, (e) => e.child(v_flex().flex_none().max_h(160).px(12).pt(6).gap(4).border_t(1).border_color(t.border)
        .child(div().text_size(11.5).text_color(t.dim).child(`依存の無い未完了の issue（${g.isolated.length}）`))
        .child(div().id("isolated").overflow_y_scrollbar().child(h_flex().flex_wrap().gap(6)
          .children(g.isolated.map((it) => this.card(it, t, { height: CARD_H, idPrefix: "iso" })))))));
  }

  // ---- 詳細 ----

  detailView(t, narrow) {
    const s = this.status, it = s.issues[this.selected];
    if (!it) return div();
    const blocking = Object.values(s.issues).filter((x) => (x.blockedBy ?? []).some((b) => b.key === it.key)).map((x) => x.key);
    const stackers = Object.values(s.issues).filter((x) => (x.stackedOn ?? []).includes(it.key)).map((x) => x.key);
    const source = { github: "GitHub の依存関係", body: "本文の Blocked by", depends: "本文の 依存" };
    const body = this.body?.key === it.key ? this.body : null;
    const row = (label, child) => h_flex().gap(8).items_start().text_size(12)
      .child(div().flex_none().w(64).text_color(t.dim).child(label)).child(div().flex_1().min_w(0).child(child));
    return v_flex().id("umbrella-detail").when(!narrow, (e) => e.w(this.clampDetail(this.detailWidth)).flex_none())
      .when(narrow, (e) => e.flex_1()).min_h(0).px(12).py(8).gap(8).overflow_y_scrollbar()
      .child(h_flex().gap(8).items_center().text_size(12)
        .child(div().id("detail-close").flex_none().px(6).rounded(4).cursor_pointer().text_color(t.muted).hover((x) => x.bg(t.hover))
          .on_click((_e, cx) => { this.selected = null; cx.notify(); }).child(narrow ? "← 戻る" : "× 閉じる"))
        .child(div().flex_1())
        .when(Boolean(it.url), (e) => e.child(div().id("detail-open").flex_none().px(6).rounded(4).cursor_pointer().text_color(t.accent)
          .hover((x) => x.bg(t.hover)).on_click(() => this.open(it.url)).child("GitHub で開く"))))
      .child(div().text_size(15).font_semibold().child(it.title))
      .child(h_flex().gap(8).items_center().text_size(12)
        .child(div().text_color(t.muted).child(`${it.repo}#${it.number}`))
        .child(div().text_color(this.colorOf(it, t)).child(this.progressLabel(it)))
        .when(!it.inTree, (e) => e.child(div().text_color(t.dim).child("umbrella の木の外"))))
      .when(it.active?.length > 0, (e) => e.child(row("着手の根拠", div().child(it.active.join("、")))))
      .when(it.assignees?.length > 0, (e) => e.child(row("担当", div().child(it.assignees.join(", ")))))
      .when(it.labels?.length > 0, (e) => e.child(row("ラベル", h_flex().flex_wrap().gap(4)
        .children(it.labels.map((l) => div().px(6).rounded(4).border_1().border_color(`#${l.color}`).text_size(11).child(l.name))))))
      .when((it.blockedBy ?? []).length > 0, (e) => e.child(row("待ち", v_flex().gap(2)
        .children(it.blockedBy.map((b, i) => h_flex().gap(6).items_center()
          .child(this.ref(b.key, t, `d-w-${i}`))
          .child(div().min_w(0).truncate().text_color(t.muted).child(s.issues[b.key]?.title ?? ""))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(source[b.source])))))))
      .when((it.stackedOn ?? []).length > 0, (e) => e.child(row("積む先", v_flex().gap(2)
        .children(it.stackedOn.map((k, i) => h_flex().gap(6).items_center().child(this.ref(k, t, `d-s-${i}`))
          .child(div().min_w(0).truncate().text_color(t.muted).child(s.issues[k]?.title ?? "")))))))
      .when(blocking.length > 0, (e) => e.child(row("待たせる", h_flex().flex_wrap().gap(2).children(blocking.map((k, i) => this.ref(k, t, `d-b-${i}`))))))
      .when(stackers.length > 0, (e) => e.child(row("積まれる", h_flex().flex_wrap().gap(2).children(stackers.map((k, i) => this.ref(k, t, `d-k-${i}`))))))
      .when(it.children.length > 0, (e) => e.child(row("子", h_flex().flex_wrap().gap(2).children(it.children.map((k, i) => this.ref(k, t, `d-c-${i}`))))))
      .child(div().pt(4).border_t(1).border_color(t.border).text_size(13)
        .child(!it.inTree ? div().text_color(t.dim).child("木の外の issue と PR は本文を取っていません（GitHub で開いて読みます）")
          : body === null || body.loading ? div().text_color(t.dim).child("読み込み中…")
          : body.error !== null ? div().text_color(t.blocked).child(body.error)
          : body.text.trim() === "" ? div().text_color(t.dim).child("本文はありません")
          // issue テンプレートの案内文は HTML コメントで書かれ、描くと本文より目立つので落とす
          : TextView.markdown(`umbrella-body-${it.key}`, body.text.replace(/<!--[\s\S]*?-->/g, "").trim()).selectable()));
  }

  render(cx, t) {
    const frame = v_flex().size_full().min_h(0).bg(t.surface).text_size(13).text_color(t.foreground)
      // 幅は詳細を右に並べるか入れ替えるかにだけ使う。最初の幅が届かないこともある（on_size_change の既知の挙動）ので、届くまでは広いとみなす
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } });
    if (this.error !== null) return frame.p(12).text_color(t.blocked).child(`${this.dir}/status.json を読めません: ${this.error}`);
    if (this.status === null) {
      return frame.p(12).gap(6).text_color(t.muted)
        .child(div().child("まだ取得していません。coordinator に /pj-threads:overview を頼むと、GitHub から取ってここに出ます"))
        .when(this.watchError !== null, (e) => e.child(div().text_size(12).text_color(t.dim).child(`（${this.dir} を監視できないので、30 秒ごとに読み直します）`)));
    }
    const s = this.status, root = s.issues[s.root], c = countsOf(s);
    const narrow = this.width !== null && this.width < DETAIL_MIN + MAIN_MIN;
    // 詳細の欄の左の境目。押してから離すまで、pane のどこにポインタがあっても幅を追わせる（on_window_mouse_move）。
    // 離したことは、境目の外で離しても届く move の pressed_button の無さで見る
    const handle = div().id("detail-resize").flex_none().w(6).h_full().cursor_col_resize()
      .bg(this.drag !== null ? t.accent : t.border).hover((x) => x.bg(t.accent))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.drag = { x: e.position.x, width: this.clampDetail(this.detailWidth) };
        cx.notify();
      });
    const tabButton = (view, label) => div().id(`view-${view}`).px(8).h(22).flex().items_center().rounded(5).cursor_pointer()
      .when(this.view === view, (e) => e.bg(t.raised).text_color(t.foreground)).when(this.view !== view, (e) => e.text_color(t.muted))
      .hover((x) => x.text_color(t.foreground)).on_click((_e, cx) => { this.view = view; cx.notify(); }).child(label);
    const main = this.view === "graph" ? this.graphView(t) : this.listView(t);
    return frame
      .child(v_flex().flex_none().px(12).pt(8).pb(8).gap(6)
        .child(h_flex().gap(8).items_center()
          .child(div().id("umbrella-root").flex_none().text_size(12).text_color(t.muted).cursor_pointer()
            .on_click((_e, cx) => this.select(s.root, cx)).child(`${s.umbrella}`))
          .child(div().flex_1().min_w(0).truncate().font_semibold().child(root?.title ?? ""))
          .child(tabButton("list", "一覧")).child(tabButton("graph", "依存の図"))
          .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${fetchedLabel(s.fetchedAt)} に取得`)))
        .child(this.bar(c, t))
        .child(h_flex().gap(12).text_size(12)
          .child(div().text_color(t.muted).child(this.countsText(c)))
          .when((s.truncated ?? []).length > 0, (e) => e.child(div().text_color(t.blocked).child(`子が多すぎて一部を取れていない: ${s.truncated.join(", ")}`))))
        .when((s.unresolved ?? []).length > 0, (e) => e.child(div().text_size(12).text_color(t.blocked).child(this.unresolvedText(s.unresolved)))))
      .child(this.selected !== null && narrow
        ? this.detailView(t, true)
        : h_flex().flex_1().min_h(0).items_stretch()
          .when(this.drag !== null, (e) => e
            .on_window_mouse_move((ev, cx) => {
              if (this.drag === null) return;
              if (ev.pressed_button !== "left") { this.endDrag(); cx.notify(); return; }
              // 境目を左へ引くと詳細が広がる
              this.detailWidth = this.clampDetail(this.drag.width - (ev.position.x - this.drag.x));
              cx.notify();
            })
            .on_mouse_up("left", (_e, cx) => { this.endDrag(); cx.notify(); }))
          .child(v_flex().flex_1().min_w(0).min_h(0).child(main))
          .when(this.selected !== null, (e) => e.child(handle).child(this.detailView(t, false))));
  }
}

// 取得の時刻を手元の時刻で短く出す（古さが分かるように）
function fetchedLabel(iso) {
  const d = new Date(iso), pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
