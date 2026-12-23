// Spaces と Agents を 1 つのツリーにした一覧。space の下に、agent と agent のいないタブをタブ順に並べる。
// space の操作と git の表示・worktree のネストは同梱の spaces mod から移したもの。

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, machines, run, exec, watchFolder, readTextFile, theme, shared, setShared, setAgentOrder, openOverlay, window, layout } from "herdr";
import { clean, telling, kidLabel, quietName } from "./label.js";
import { anyAffectsBranch } from "./gitwatch.js";
import { kidLook, kidRows, mostUrgent, foldLook } from "./kids.js";
import { noteCache, applyHc, pruneCache, cacheState, cacheLook } from "./cache.js";
import { childCwdsOf, projectFoldersOf, coordinatorProjectOf, listingOf, countsLabel, countsTip, signatureOf, unlistedTerminalsOf } from "./coordinator.js";

// spaces mod (mods/spaces/main.js) の MARK の写し。Spaces と同じ色でアイコンを描くため
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

function spaceMark(t, id, name) {
  const color = (shared("space.colors") ?? {})[id] ?? "ansi6";
  const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
  return h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child([...name][0]?.toUpperCase() ?? "?");
}

// 色の割り当ては spaces mod の render が持っていた役目で、これが無いと新しい space が全部同じ色になる
function assignColors(sp) {
  const ids = new Set(sp.map(p => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of sp) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = c => Object.values(kept).filter(v => v === c).length;
    kept[p.id] = PALETTE.reduce((best, c) => uses(c) < uses(best) ? c : best);
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

function lead(tab, all = panes()) {
  const mine = all.filter(p => p.tab === tab.id && p.terminal);
  return mine.find(p => p.program?.agent) ?? mine.find(p => p.focused) ?? mine[0];
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  return (tab.name === prog || !tab.named) && telling(live, l?.program) ? live : tab.name;
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// pj ls の待ちの上限（hc get と同じ）。1 度も読めていない project を読み直すまでの間も同じにして、呼び出しを重ねない
const PJ_TIMEOUT = 10000;

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// 状態の色。theme に asking（kids.js の kidLook）の色は無いので、一覧（project-threads）の要対応のタブと同じ blocked の色にする
const tone = (t, s) => t[s === "asking" ? "blocked" : s];

// space の下の行の罫線。x は親のアイコンの中心。最後の行以外は次の行まで縦線を伸ばす
const connector = (t, { x, last }) => [
  div().absolute().left(x).top(0).w(9).h(15).border_l(1.5).border_b(1.5).border_color(t.input).rounded_bl(6),
  ...(last ? [] : [div().absolute().left(x).top(15).bottom(0).border_l(1.5).border_color(t.input)]),
];

export default class Agents extends View {
  init(_props, cx) {
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    // claude の terminal が working を抜けた時刻（cache.js の noteCache）。mod 自身が見た時刻も残るよう、再起動をまたいで持つ。
    // 古いキー "cache" は terminals() の古い status_ms で入れた時刻を持つので、読まずに消す
    localStorage.removeItem("cache");
    this.cache = JSON.parse(localStorage.getItem("cache.turns") ?? "{}");
    this.cacheWatched = new Set(); // この mod が動き始めてから見た claude の address
    this.cacheAsk = new Map(); // address -> turn: hc get で working を抜けた時刻を聞くもの
    this.cacheAsked = new Map(); // address -> turn: 聞いたもの（同じ turn では聞き直さない）
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    // coordinator の address -> { key（子の作業フォルダの組）, found（coordinatorProjectOf の結果。読み終える前は null）, error }
    this.coordinators = new Map();
    // project のフォルダ -> { bin, listing, error, watchError, signature, watching, loading, again, retrying }: coordinator の行の畳みに出す thread の数の元
    this.projects = new Map();
    cx.timer.every(30000, (cx) => cx.notify());
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (this.cacheAsk.size) this.askHc(cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // mod が動く前に working を抜けていた claude の、抜けた時刻を hc に聞く（cache.js の applyHc）。
  // mod の terminals() の status_ms は古いまま更新されないので使えず、hc get は core の今の値を返す
  askHc(cx) {
    const asks = [...this.cacheAsk];
    this.cacheAsk.clear();
    for (const [address, turn] of asks) this.cacheAsked.set(address, turn);
    cx.spawn(async (cx) => {
      for (const [address] of asks) {
        try {
          const r = await exec("hc", ["get", address, "--json"], { timeout: 10000 });
          if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
          applyHc(this.cache, address, JSON.parse(r.stdout));
        } catch (e) {
          // 行の ? の hover に出す。次に turn が進めば noteCache が作り直して消える
          if (this.cache[address]) this.cache[address] = { ...this.cache[address], err: String(e?.message ?? e).slice(0, 80) };
        }
      }
      localStorage.setItem("cache.turns", JSON.stringify(this.cache));
      cx.notify();
    });
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top.stdout.trim()}/.git` };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          const changed = await watchFolder(repo);
          // git add や他の worktree の作業でも .git は変わるが、行に出る branch と ahead/behind は変わらない。
          // 見分けを外しても、FALLBACK の取り直しが拾う
          if (!anyAffectsBranch(changed, repo)) continue;
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  // agent（`address`）が coordinator を務める project を探した結果: { found（coordinatorProjectOf の結果。違う・読み終える前は null）, error }。
  // 子の作業フォルダの組が無ければ（ほかのマシンの agent・動いている子が無い）null。
  // project.json の読みは非同期なので結果を覚えておき、子の作業フォルダの組が変わったときだけ読み直す（描くたびには読まない）
  coordinatorOf(address, all, cx) {
    const cwds = childCwdsOf(address, all);
    if (cwds === null || cwds.length === 0) return null;
    const key = JSON.stringify(cwds);
    let c = this.coordinators.get(address);
    if (c?.key !== key) {
      c = { key, found: null, error: null };
      this.coordinators.set(address, c);
      cx.spawn(async (cx) => {
        try {
          const configs = [];
          for (const folder of projectFoldersOf(cwds)) configs.push({ folder, text: await readTextFile(`${folder.replace(/\/$/, "")}/project.json`) });
          c.found = coordinatorProjectOf(address, configs);
        } catch (e) {
          c.error = String(e?.message ?? e);
        }
        if (this.coordinators.get(address) === c) cx.notify();
      });
    }
    return c;
  }

  // coordinator の行に出す project の thread の数（pj ls --json）。読み直すきっかけは project-threads の一覧（main.js）と同じにし、数が一覧と同時に変わるようにする:
  // pj ls の watch の下の terminal の変化（報告の写しのラベルを含む。signatureOf）、watch のフォルダの監視（中の変化ならどれでも）、
  // pj ls にまだ出ていない terminal が watch の下にあるうちの 1 秒ごとの読み直し（unlistedTerminalsOf）。
  // `found`: coordinatorOf の found。`all`: terminals()。描くたびに呼ぶ。描かなかった project は render が this.projects から外し、監視も止まる
  threadsOf({ folder, bin }, all, cx) {
    let p = this.projects.get(folder);
    // coordinator を開き直すと coordinator.bin が変わりうるので、違えば読み直す
    if (!p || p.bin !== bin) {
      p = { bin, listing: null, error: null, watchError: null, signature: null, watching: false, loading: false, again: false, retrying: false };
      this.projects.set(folder, p);
      this.reloadThreads(folder, p, cx);
    }
    if (p.listing !== null) {
      const signature = signatureOf(p.listing.watch, all);
      if (signature !== p.signature) {
        p.signature = signature;
        this.reloadThreads(folder, p, cx);
      }
    }
    // 1 度も読めていなければ watch が分からず、terminal の変化も監視もきっかけにできないので、間を置いて読み直す
    const wait = p.listing === null ? (p.error === null ? null : PJ_TIMEOUT) : unlistedTerminalsOf(p.listing, all).length ? 1000 : null;
    if (wait !== null && !p.loading && !p.retrying) {
      p.retrying = true;
      cx.timer.after(wait, (cx) => {
        p.retrying = false;
        if (this.projects.get(folder) === p) this.reloadThreads(folder, p, cx);
      });
    }
    return p;
  }

  // 読んでいる間に次の変化が来たら、終わってからもう一度読む。
  // signature は pj ls を呼ぶ直前の terminal で作り、読んでいる間の terminal の変化を次の描画で読み直させる
  reloadThreads(project, p, cx) {
    if (p.loading) {
      p.again = true;
      return;
    }
    p.loading = true;
    cx.spawn(async (cx) => {
      do {
        p.again = false;
        const seen = terminals();
        const read = p.bin === null
          ? { error: "project.json に coordinator.bin がありません（coordinator を開き直すと、pj のあるフォルダが書かれます）" }
          : await exec(`${p.bin}/pj`, ["ls", project, "--json"], { timeout: PJ_TIMEOUT })
            .then(listingOf, (e) => ({ error: `pj ls を実行できません: ${String(e?.message ?? e)}` }));
        if (read.error !== undefined) {
          p.error = read.error;
          continue;
        }
        p.listing = read.listing;
        p.error = null;
        p.signature = signatureOf(read.listing.watch, seen);
        if (!p.watching) this.watchThreads(project, p, cx);
      } while (p.again);
      p.loading = false;
      cx.notify();
    });
  }

  // 最初に pj ls を読めた後に、その watch のフォルダを監視する
  watchThreads(project, p, cx) {
    p.watching = true;
    const watch = p.listing.watch;
    cx.spawn(async (cx) => {
      while (this.projects.get(project) === p) {
        try {
          await watchFolder(watch);
        } catch (e) {
          // 監視が止まると、質問の書き込みと片付けが次の thread の terminal の変化（報告と入力のラベルを含む）まで数に出ない。黙って止めず hover に出す
          p.watchError = String(e?.message ?? e);
          cx.notify();
          return;
        }
        if (this.projects.get(project) === p) this.reloadThreads(project, p, cx);
      }
    });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  trackCache(all, now) {
    const live = all.filter((t) => t.state === "live");
    let dirty = false;
    for (const t of live) {
      const { changed, ask } = noteCache(this.cache, t, now, this.cacheWatched);
      dirty = changed || dirty;
      if (ask && this.cacheAsked.get(t.address) !== t.turn) this.cacheAsk.set(t.address, t.turn);
    }
    if (!dirty) return;
    pruneCache(this.cache, new Set(live.map((t) => t.address)), now);
    localStorage.setItem("cache.turns", JSON.stringify(this.cache));
  }

  // アイコンの横の prompt cache の丸。丸を出さない行（claude でない、まだ要求していない）も同じ幅を空けて、名前の頭を揃える。
  // フォントが変わると丸が代わりのフォントで描かれて幅がばらつくので、幅を固定した箱に入れる
  cacheSlot(term, now, color) {
    const look = cacheLook(cacheState(term, this.cache), now);
    const box = div().w(8).flex_none().flex().items_center().justify_center().text_color(color);
    return look ? box.id(`cache-${term.address}`).tooltip(look.tip).child(look.glyph) : box;
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  // `parent`: 木の根の agent の行に出ている名前。孫の行もその行の下に並ぶので、同じ名前と比べる
  subRow(t, s, shown, conn, parent, now) {
    const k = s.t;
    const st = kidLook(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    const label = kidLabel(k, parent);
    // 行頭で落とした親の名前も hover では読めるよう、全文を出す
    const full = kidLabel(k);
    return h_flex()
      .id(`sub-${k.address}`)
      .relative()
      .pl(conn ? conn.x + 45 : 39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.peek(k.address))
      .when(Boolean(conn) && !conn?.last, (el) => el.child(div().absolute().left(conn.x).top(0).bottom(0).border_l(1.5).border_color(t.input)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(3).child(pic)))
      .child(this.cacheSlot(k, now, on ? t.foreground : t.muted).mr(6))
      // 幅が狭く題名は行の中で切れるので、全文は hover で出す
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).tooltip(full).child(label))
      .child(this.status(t, { status: st }));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // 報告で人の対応を待っている子は、Needs you の札でなく blocked の色の点にする。Needs you と違って通知されず畳みにも隠れるので、
    // 同じ札にすると「Needs you と出るのに通知が来ない」行になる
    if (a.status === "asking") return div().size(7).mx(3).flex_none().rounded(4).bg(tone(t, a.status));
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  // Only what's unusual, after the name: "herdr · spike ↑2 ↓1". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" · ");
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`↑${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`↓${g.behind}`)));
  }

  // space の親行。切り替えを on_click にしているのは、シェブロンの stop_propagation で止められるようにするため
  spaceHeader({ w, i, g, tree }, t, count) {
    const open = !this.folded.has(w.id);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    return h_flex()
      .relative()
      .id(`space-${w.id}`)
      .pl(tree ? 30 : 8)
      .pr(8)
      .h(30)
      .flex_none()
      .gap(9)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        }
        cx.notify();
      })
      .on_click(() => run("space.select", { id: w.id }))
      // A popup is as tall as its items; height is only the most.
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } }))
      .child(tree ? svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim) : spaceMark(t, w.id, w.name))
      .child(div().flex_shrink(0).max_w(150).truncate().text_size(14).text_color(w.active ? t.foreground : t.muted).child(w.name))
      .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
      .when(!open, (el) => el
        .child(div().flex_none().text_size(11).text_color(t.dim).child(String(count)))
        .when(Boolean(w.status) && w.status !== "idle", (el) => el.child(this.status(t, { status: w.status }, true))))
      .child(div()
        .id(`fold-${w.id}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(w.id) : this.folded.delete(w.id);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11)));
  }

  compact({ w, i }, t) {
    return h_flex()
      .id(`space-${w.id}`)
      .h(26)
      .px(8)
      .flex_none()
      .items_center()
      .gap(4)
      .when(w.active, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, { status: w.status }, true)));
  }

  render(cx) {
    const t = theme();
    const collapsed = narrow();
    assignColors(spaces());
    const spaceRows = this.ordered();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    const ps = panes();
    this.migratePins(all);
    const cur = focused();
    const shown = cur?.agent;
    const now = Date.now();
    this.track(list, now);
    this.trackCache(all, now);
    // agent の行の cache は、その agent の terminal（status_ms・turn を持つ）で見る
    const byAddress = new Map(all.map((k) => [k.address, k]));
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    // 行はタブの代わりでもあるので、同じタブの shell にフォーカスがあるときも agent の行を選択中にする
    const selected = list.find((a) => a.tab === cur?.tab && a.focused) ?? list.find((a) => a.tab === cur?.tab);

    // 畳んでいても Needs you の子は行に出す（kidRows）。畳んだ状態（this.folded）は変えない
    const withKids = (a, conn) => {
      const subs = this.tree(all, a.address);
      const { rows, hidden } = kidRows(subs, this.folded.has(a.address), this.listed);
      return [row(a, subs, hidden, conn), ...rows.map((s) => this.subRow(t, s, shown, conn, rowText(a), now))];
    };

    // この描画で数を出した project と、project を探した agent。ほかは this.projects・this.coordinators から外す
    // （coordinator が終わった・行が畳んだ space に隠れた）
    const counted = new Set();
    const asked = new Set();
    // coordinator の行の畳みに出す、project の thread の数（pj ls --json の tabs を鍵の順に。一覧のタブと同じ数）と hover の文と、
    // 色に足す要対応の数（need。tabs の先頭の値。読めないときは null）。読み終える前は null
    const threadsLook = (found) => {
      const p = this.threadsOf(found, all, cx);
      counted.add(found.folder);
      if (p.error !== null) return { text: "?", tip: `thread の数を読めません: ${p.error}`, need: null };
      if (p.listing === null) return null;
      const { tabs, watch } = p.listing;
      const stopped = p.watchError === null ? "" : `\n${watch} を監視できません（質問の書き込みと片付けは、次の thread の報告か terminal の変化まで数に出ません）: ${p.watchError}`;
      return { text: countsLabel(tabs), tip: `${countsTip(tabs)}${stopped}`, need: tabs[0][1] };
    };

    // The fold chevron; folded, the count of the kids still hidden, colored by the most urgent of them.
    // 畳んでも出ている Needs you の子は数えない。数えると、見えている行と合わせて子が多くいるように読める。
    // coordinator の行は、子の数の代わりに project の thread の数を出す（隠れている子には報告の遅れの見張りや thread の
    // sub-agent も入り、止まった thread は子にいないので、子の数は thread の数と合わない）。色には要対応の数も足す（foldLook）
    const fold = (a, hidden) => {
      const open = !this.folded.has(a.address);
      const c = this.coordinatorOf(a.address, all, cx);
      if (c !== null) asked.add(a.address);
      const project = c?.found ?? null;
      const look = c !== null && c.error !== null ? { text: "?", tip: `project.json を読めません: ${c.error}`, need: null }
        : project === null ? null : threadsLook(project);
      const top = foldLook(mostUrgent(hidden, this.listed), look?.need ?? null);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (tone(t, top) ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open && look === null && project === null && hidden.length > 0, (el) => el.child(String(hidden.length)))
        .when(!open && look !== null, (el) => el.child(div().id(`threads-${a.address}`).tooltip(look.tip).child(look.text)));
    };

    // A row reads "space · detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same. 1 タブに agent が複数いても行が同じ名前にならないよう、自分の pane の title を使う
    const tabs = spaces().flatMap(s => s.tabs);
    const label = (a) => {
      const tab = tabs.find(tab => tab.id === a.tab);
      return tab ? title(tab, ps.find(p => p.pane === a.pane)) : a.title || a.program?.name || "";
    };
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    // Under a space header the space goes without saying; an automatic tab number says nothing.
    // Without a space header above (pinned) the row names its space.
    const rowName = (a) => {
      const more = detail.get(a.address);
      return a.pinned ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
    };
    // 行に見えている名前の全体。ピン留めの行は「space · detail」と出る
    const rowText = (a) => (a.pinned && detail.get(a.address) ? `${rowName(a)} · ${detail.get(a.address)}` : rowName(a));

    const row = (a, subs, hidden, conn) => {
      const pic = icon(a.program, 16, t.foreground);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const when = this.since(a);
      const on = a.address === selected?.address;
      const quiet = quietName(a.status, on);
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      const more = detail.get(a.address);
      const name = rowName(a);
      return h_flex()
        .id(`ag-${a.address}`)
        .relative()
        .pl(conn ? conn.x + 14 : 8)
        .pr(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(on, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(Boolean(conn), (el) => el.children(connector(t, conn)))
        // アイコンと cache の丸は間を詰めて 1 つにし、名前の幅を食う量を小さくする
        .child(h_flex().flex_none().gap(3).items_center()
          .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
            .when(subs.length > 0, el => el.on_click((_e, cx) => {
              cx.stop_propagation();
              this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
              cx.notify();
            })).child(pic)))
          .child(this.cacheSlot(byAddress.get(a.address) ?? a, now, quiet ? t.muted : t.foreground)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(isPinned && more ? 120 : 200).truncate().text_color(quiet ? t.muted : t.foreground).child(name))
          .when(isPinned && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, hidden)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a));
    };

    // agent のいないタブの行。pane.focus は agent の行と同じ経路で、別の space のタブにも移れる
    const tabRow = (w, tab, conn) => {
      const l = lead(tab, ps);
      const on = cur?.tab === tab.id;
      const pic = icon(l?.program, 16, t.muted) ?? svg("mods/workspace-chrome/terminal.svg").size(16).flex_none().text_color(t.muted);
      return h_flex()
        .id(`tab-${tab.id}`)
        .relative()
        .pl(conn.x + 14)
        .pr(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(on, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => {
          if (l) return run("pane.focus", { pane: l.pane });
          run("space.select", { id: w.id });
          run("tab.select", { id: tab.id });
        })
        .children(connector(t, conn))
        .child(pic)
        .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(tab.name));
    };

    const pinnedHeader = () => {
      const open = !this.folded.has("pinned");
      return h_flex()
        .id("pinned")
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add("pinned") : this.folded.delete("pinned");
          cx.notify();
        })
        .child(div().truncate().child("Pinned"))
        .when(!open, (el) => el.child(div().child(String(pinned.length))))
        .child(div().flex_1())
        .when(!open, (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none()));
    };

    // ピン留めした agent は Pinned に移るので、そのタブを agent なしのタブとして二重に出さない
    const entriesOf = (w) => w.tabs.flatMap((tab) => {
      const mine = rest.filter((a) => a.tab === tab.id);
      if (mine.length) return mine.map((a) => ({ a }));
      return tab.settled || pinned.some((a) => a.tab === tab.id) ? [] : [{ tab }];
    });

    const spaceBlock = (r) => {
      const entries = entriesOf(r.w);
      const head = this.spaceHeader(r, t, entries.length);
      if (this.folded.has(r.w.id)) return [head];
      const x = r.tree ? 36 : 16;
      return [head, ...entries.flatMap((e, n) => {
        const conn = { x, last: n === entries.length - 1 };
        return e.a ? withKids(e.a, conn) : [tabRow(r.w, e.tab, conn)];
      })];
    };

    const rows = collapsed
      ? spaceRows.map((r) => this.compact(r, t))
      : [
          ...(pinned.length ? [pinnedHeader(), ...(this.folded.has("pinned") ? [] : pinned.flatMap((a) => withKids(a, null)))] : []),
          ...spaceRows.flatMap(spaceBlock),
        ];
    for (const project of this.projects.keys()) if (!counted.has(project)) this.projects.delete(project);
    for (const address of this.coordinators.keys()) if (!asked.has(address)) this.coordinators.delete(address);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(h_flex().h(31).pl(16).pr(10).flex_none().items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always")
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; this.over = null; cx.notify(); })
        .children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
