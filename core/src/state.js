// thread の行をどの見出しに入れ、何を出すかを決める。herdr に依存させず、node のテストから読めるようにしてある。
// sidebar（my-agents）の coordinator の行の数は、pj ls --json（bin/pj-ls.ts がこのファイルで数える）から読む
// 型は JSDoc で書く（mod の QuickJS が読むので TS にしない）。次の行の指示で、core/tsconfig.json の include に入れた
// このファイルの中身も、tsc が型の通りかを確かめる
// @ts-check

/** @typedef {"許可待ち" | "エラー" | "あなた待ち" | "行き詰まり" | "作業中" | "待機中" | "未報告" | "報告済み" | "停止"} Group */
/** @typedef {"要対応" | "作業中" | "待ち" | "対応完了"} Tab */
/** @typedef {"blocked" | "working" | "ansi2"} TabColor */
/**
 * bin/report が status.json に書く形（bin/report.ts の writeJsonFile の呼び出し）
 * @typedef {{ status: string, summary: string, at: string, expectedAt?: string, detail?: string, contextTokens?: number }} Report
 */
/** @typedef {{ status: string, at: string }} CurrentReport */
/**
 * thread.json のうち読む項目
 * @typedef {{ id: string, terminal?: string, supersededBy?: string, title?: string, model?: string, startedAt?: string,
 *   [key: string]: unknown }} ThreadRecord
 */
/** @typedef {ThreadRecord & { report: Report | null, question: string | null, current: CurrentReport | null }} Thread */
/**
 * 一覧が読む terminal の 1 件。lib/host.ts の ListTerminal をそのまま渡せる形
 * @typedef {{ address: string, state?: string, status?: string | null, cwd?: string | null, labels?: Record<string, string> }} Terminal
 */
/** @typedef {{ thread: Thread, terminal: Terminal | null, group: Group, summary: string }} Row */
/** @typedef {{ allow: string[], confirm: string[] }} Rules */

// 一覧に出す順。人の対応が要るものを上に置く
/** @type {Group[]} */
export const GROUPS = ["許可待ち", "エラー", "あなた待ち", "行き詰まり", "作業中", "待機中", "未報告", "報告済み", "停止"];

/** @type {Partial<Record<string, Group>>} */
const BY_REPORT = { "needs-you": "あなた待ち", blocked: "行き詰まり", waiting: "待機中", done: "報告済み" };

// 報告の印（threads/<id>/report-current。lib/report-mark.ts の setCurrentReport が「<status> <報告の時刻>」の 1 行で書く）の中身を
// { status, at } にする。印が無ければ（text が null）null。thread.current に入れて使う
/**
 * @param {string | null | undefined} text
 * @returns {CurrentReport | null}
 */
export function currentReportOf(text) {
  const m = /^(\S+) (\S+)/.exec(text ?? "");
  return m ? { status: m[1], at: m[2] } : null;
}

// 一覧（main.js）・pj ls（bin/thread-files.ts）が同じ thread を同じ値で読むよう、読む規則をここに置く。
// ファイルを読む手段（herdr の readTextFile・node の fs）だけを各自に残す。

// threads/ の直下の名前のうち、読む thread の id（t<数字>）を古い順に。片付けた .deleted/ はここで外れる
/**
 * @param {string[]} names
 * @returns {string[]}
 */
export function threadIdsOf(names) {
  return names.filter((name) => /^t\d+$/.test(name)).sort();
}

// threads/<id>/ の thread.json・status.json・question.md・report-current の中身（無いファイルは null）から、一覧が使う thread の値を組む。
// bin/start は terminal を起動してから thread.json を書くので、thread.json がまだ無ければ null（一覧に出さない）
// JSON の中身は確かめず、書き手（bin/start・bin/report）が書く形として読む
/**
 * @param {{ thread: string | null, status: string | null, question: string | null, current: string | null }} files
 * @returns {Thread | null}
 */
export function threadOf({ thread, status, question, current }) {
  if (thread === null) return null;
  return {
    .../** @type {ThreadRecord} */ (JSON.parse(thread)),
    report: status === null ? null : /** @type {Report} */ (JSON.parse(status)),
    question,
    current: currentReportOf(current),
  };
}

// terminal: thread の claude が動いている terminal（terminals() の 1 件）。動いていなければ null。
// current: 報告の印（currentReportOf）。
// 作業中（working）は、報告の印が無いときだけ作業中に入れる。印は thread への入力のたびに hook が消し
// （バックグラウンドの作業の終わりの知らせでは消さない）、done の後の入力に返事だけで答えたターンの終わりに付け直すので、
// 印が残っていれば報告の後に続きの作業をしていない。そのうえで working と出るのは、報告したターンの残り（報告の直後）か、
// そのターンで run_in_background で起動したコマンドやバックグラウンドの subagent が動いていて、ターンを終えても working と
// 出ている間。どちらも thread は報告で区切りを付けているので、報告の見出しに入れる（作業中に入れると、done の後に
// バックグラウンドのコマンドが残った thread がいつまでも作業中に見え、needs-you の後なら要対応に出ない）。
// question: coordinator が書いた未回答の質問（threads/<id>/question.md）があるか。user の答えを待っているので、
// 止まっている thread は報告の印が要対応のものでなくてもあなた待ちに入れる。coordinator は done の要約に残った判断も
// 質問にし（done は report が質問を閉じた後に届く）、印は thread への入力のたびに消えるので、印だけで決めると
// 質問のある thread が報告済み・未報告に入る。terminal が消えても（マシンの再起動など）同じ
// （message は止まった thread を再開してから答えを送る）
/**
 * @param {Pick<Terminal, "status"> | null} terminal
 * @param {boolean} [question]
 * @param {Pick<CurrentReport, "status"> | null} [current]
 * @returns {Group}
 */
export function groupOf(terminal, question = false, current = null) {
  if (!terminal) return question ? "あなた待ち" : "停止";
  if (terminal.status === "blocked") return "許可待ち";
  if (terminal.status === "error") return "エラー";
  // 印が無いと鍵は undefined（文字列の "undefined" として読まれ、どれにも当たらない）
  const reported = BY_REPORT[/** @type {string} */ (current?.status)];
  if (terminal.status === "working" && !reported) return "作業中";
  const group = reported ?? "未報告";
  return question && TAB_OF[group] !== "要対応" ? "あなた待ち" : group;
}

// 一覧の上に並べるタブ。開いたときは先頭（user が動かないと進まない thread）を選ぶ。
// 対応完了は見返すことが少ないので末尾に置く
/** @type {Tab[]} */
export const TABS = ["要対応", "作業中", "待ち", "対応完了"];

// タブの色（theme() の色の名前）。user の希望（要対応 = オレンジ、作業中と待ち = 黄、対応完了 = 緑）に近いものを選ぶ。
// theme にオレンジは無く、いちばん近いのが blocked（暗い theme で珊瑚色、paper で赤）。
// done は青なので、緑には端末の緑（ansi2）を使う。どれも明暗の theme ごとに読める値が入っている。
// Tern のプラグインは state.js を読めないので、tern-plugin/host.luau の TAB_TONE に Tern の tone で写しがある
// （core/tests/tern-plugin.test.ts が揃っているかを確かめる）
/** @type {Record<Tab, TabColor>} */
const TAB_COLOR = { "要対応": "blocked", "作業中": "working", "待ち": "working", "対応完了": "ansi2" };

/**
 * @param {Tab} tab
 * @returns {TabColor}
 */
export function tabColorOf(tab) {
  return TAB_COLOR[tab];
}

// 見出しをどのタブに入れるか。この一覧の前に使っていた仕組みの数の判定（b → 要対応、w → 作業中、i → 対応完了か待ち）に
// 合わせるが、waiting の報告は CI などの待ちの件数がタブで分かるよう、作業中（前の仕組みでは w）でなく待ちに入れる。
// 停止はふつう done の後で、続きを頼むかは coordinator が決めるので、要対応でなく対応完了に入れる
/** @type {Record<Group, Tab>} */
const TAB_OF = {
  "許可待ち": "要対応",
  "エラー": "要対応",
  "あなた待ち": "要対応",
  "行き詰まり": "要対応",
  "作業中": "作業中",
  "待機中": "待ち",
  "未報告": "待ち",
  "報告済み": "対応完了",
  "停止": "対応完了",
};

/**
 * @param {Group} group
 * @returns {Tab}
 */
export function tabOf(group) {
  return TAB_OF[group];
}

// タブごとの thread の数。0 件のタブも消さずに出すので、全部のタブを持つ
/**
 * @param {{ group: Group }[]} rows
 * @returns {Record<Tab, number>}
 */
export function tabCountsOf(rows) {
  const counts = /** @type {Record<Tab, number>} */ (Object.fromEntries(TABS.map((tab) => [tab, 0])));
  for (const row of rows) counts[tabOf(row.group)] += 1;
  return counts;
}

/**
 * @param {Tab} tab
 * @param {number} count
 * @returns {string}
 */
export function tabLabel(tab, count) {
  return `${tab}(${count})`;
}

// 行に出す要約。thread に入力があると報告の印が消えるので、印と時刻の合わない古い報告は出さない。
// 止まった thread には最後の報告を出す（続きを頼むかの手がかりになる）
/**
 * @param {object | null} terminal
 * @param {Pick<Report, "status" | "summary" | "at"> | null} report
 * @param {Pick<CurrentReport, "at"> | null} [current]
 * @returns {string}
 */
export function summaryOf(terminal, report, current = null) {
  if (!report) return "";
  if (!terminal) return `最後の報告 ${report.status}: ${report.summary}`;
  return current?.at === report.at ? report.summary : "";
}

// thread の terminal の増減・状態と、報告の印の写しのラベルの時刻（report.at）をまとめた文字列。変わったときだけ threads/ を読み直す。
// 報告と入力は threadsChanged も拾うが、threads/ の監視が止まると、terminal の状態を変えない報告（返事だけのターンの後に
// 付け直す done など）が一覧に出ないので、ラベルの変化でも読み直す。bin/ は印のファイルを変えてからラベルを変える。
// ラベルはきっかけにだけ使い、見出しと要約は印のファイルで決める（groupOf・summaryOf）
/**
 * @param {string} project
 * @param {Terminal[]} terminals
 * @returns {string}
 */
export function signatureOf(project, terminals) {
  const prefix = `${project}/threads/`;
  return JSON.stringify(
    terminals
      .filter((x) => (x.cwd ?? "").startsWith(prefix))
      .map((x) => [x.address, x.state, x.status ?? null, x.labels?.["report.at"] ?? null]),
  );
}

// 動いている thread の terminal のうち、記録（threads/<id>/thread.json）をまだ読めていないものの thread の id。
// bin/start は terminal が状態を報告するのを待ってから thread.json を書くので、その報告をきっかけに読み直すと
// thread.json が間に合わない。その後に terminal の変化が無い（作業が続いて報告もしない）と、signatureOf だけでは
// 読み直すきっかけが来ず、一覧に出ないままになる
/**
 * @param {string} project
 * @param {Terminal[]} terminals
 * @param {{ id: string }[]} threads
 * @returns {string[]}
 */
export function unreadThreadIds(project, terminals, threads) {
  const prefix = `${project}/threads/`;
  const known = new Set(threads.map((x) => x.id));
  return terminals
    .filter((x) => x.state === "live" && (x.cwd ?? "").startsWith(prefix))
    // 直前の filter で cwd は文字列と決まっている
    .map((x) => /** @type {string} */ (x.cwd).slice(prefix.length).split("/")[0])
    .filter((id) => /^t\d+$/.test(id) && !known.has(id));
}

// watchFolder(<project>/threads) が返した変更のうち、読み直すきっかけにするもの。質問とフォルダの出入りは terminal の変化を
// 伴わないので、signatureOf では拾えない。
// - 報告の印（report-current）の出入り。bin/report が status.json を書き終えてから置き、入力を受けると消える。写しのラベルを
//   付けられなかったときも拾える
// - 質問（question.md）の書き込みと回答済みへの移動。coordinator が Write で書く
// - thread のフォルダそのものの出入り。bin/cleanup は terminal を終わらせて消してから threads/<id> を .deleted/ へ移すので、
//   terminal の変化での読み直しは移す前を読み、片付けた thread が次の terminal の変化まで一覧に残る。
//   移動は元（threads/<id>）と先（threads/.deleted/<id>）の両方のパスで届く（FSEvents の実測）。フォルダの中のファイルの変化では読み直さない
// 束に threads/ そのものが入っていれば、溢れて取りこぼした変更があるので読み直す
/**
 * @param {string} project
 * @param {string[]} paths
 * @returns {boolean}
 */
export function threadsChanged(project, paths) {
  const root = `${project}/threads`;
  return paths.some((p) => p.replace(/\/+$/, "") === root
    || /\/threads\/t\d+\/(?:question\.md|report-current)$/.test(p)
    || /\/threads\/(?:\.deleted\/)?t\d+\/?$/.test(p));
}

// thread ごとに、動いている terminal・見出し・要約を付け、見出しの順（同じ見出しの中は新しい id が上）に並べる。
// 引き継いだ thread（supersededBy）には terminal を結ばない。message・見張り・cleanup はどれも引き継いだ thread を終わったものと
// 扱い、ふだんは引き継ぎで claude を止めるので terminal も finished になる。止められなかったとき（hc kill の失敗、起動の引数の
// 判定の食い違い）に terminal と報告の印で決めると、送れない thread が要対応に出続ける。止めたときと同じく、止まった thread として
// 最後の報告（superseded の要約）を出し、行を押すと前の報告の詳細を開く
/**
 * @param {Thread[]} threads
 * @param {Terminal[]} terminals
 * @returns {Row[]}
 */
export function rowsOf(threads, terminals) {
  return threads
    .map((thread) => {
      const terminal = typeof thread.supersededBy === "string"
        ? null
        : terminals.find((x) => x.address === thread.terminal && x.state === "live") ?? null;
      return { thread, terminal, group: groupOf(terminal, hasQuestion(thread), thread.current), summary: summaryOf(terminal, thread.report, thread.current) };
    })
    .sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || b.thread.id.localeCompare(a.thread.id));
}

// 未回答の質問。coordinator が thread の blocked / needs-you の報告を受けて threads/<id>/question.md に書き、
// 回答済みにすると（bin/close-question。message と report も呼ぶ）threads/<id>/questions/ へ移る。thread.question はその中身
/**
 * @param {{ question?: unknown } | null | undefined} thread
 * @returns {boolean}
 */
export function hasQuestion(thread) {
  return typeof thread?.question === "string";
}

// thread が needs-you・blocked を報告してから、coordinator が質問のファイルを書くまでの行（一覧に「質問を準備中」と出す）。
// 見出しがあなた待ち・行き詰まりで質問の無い行は、terminal が動いていて報告の印が needs-you・blocked の行だけになる
// （terminal の無い行は、質問が無ければ停止）。3 つの一覧が同じ判定を使うよう、ここにだけ置く
/**
 * @param {Pick<Row, "thread" | "group">} row
 * @returns {boolean}
 */
export function isQuestionPending(row) {
  return !hasQuestion(row.thread) && (row.group === "あなた待ち" || row.group === "行き詰まり");
}

/**
 * @param {{ question?: unknown }[]} threads
 * @returns {number}
 */
export function questionCount(threads) {
  return threads.filter(hasQuestion).length;
}

// 行に出す質問の一言。最初の見出しの文字（無ければ最初の空でない行）
/**
 * @param {unknown} text
 * @returns {string}
 */
export function questionTitleOf(text) {
  if (typeof text !== "string") return "";
  const lines = text.replace(/<!--[\s\S]*?(-->|$)/g, "").split("\n").map((line) => line.trim()).filter(Boolean);
  const heading = lines.map(headingOf).find(Boolean);
  return heading ? heading[1] : (lines[0] ?? "");
}

/**
 * @param {number} count
 * @returns {string}
 */
export function questionLabel(count) {
  return `質問 ${count}`;
}

// 行を押したときに pane の中で詳細（質問か最後の報告）を開くか。開かない行は、これまでどおり thread の画面を重ねて開く。
// 許可待ちとエラーは画面で答える・見るものなので画面を開く。terminal の無い行は画面を開けないので詳細を開く
/**
 * @param {Group} group
 * @param {object | null} terminal
 * @returns {boolean}
 */
export function opensDetail(group, terminal) {
  return group === "あなた待ち" || group === "行き詰まり" || !terminal;
}

// 詳細に出すもの。want は user が選んだ側（"question" か "report"）で、無い側を選んでいればもう一方を出す。
// 質問も報告の写しも無ければ、status.json の要約だけを出す（"summary"）。報告の写しの無い古い thread がある
/**
 * @param {{ question?: unknown, report?: { detail?: unknown } | null } | null | undefined} thread
 * @param {"question" | "report"} want
 * @returns {"question" | "report" | "summary"}
 */
export function detailKindOf(thread, want) {
  const question = hasQuestion(thread);
  const report = typeof thread?.report?.detail === "string";
  if (want === "report" && report) return "report";
  if (question) return "question";
  return report ? "report" : "summary";
}

// 報告の写し（detail）の無い報告を詳細に出すときの Markdown
/**
 * @param {{ status?: unknown, at?: unknown, summary?: unknown } | null} report
 * @returns {string}
 */
export function reportSummaryText(report) {
  if (!report) return "報告はまだありません。";
  return `**${report.status}**（${report.at}）\n\n${report.summary}\n\nこの報告には詳細のファイルがありません。`;
}

// TextView の id に含める本文の指紋。同じ id のまま本文が変わったときに描き直されるかが分からないので、本文ごとに id を変える
/**
 * @param {string} text
 * @returns {string}
 */
export function textKey(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// 最後の報告の時点の context の大きさ（status.json の contextTokens）を、claude の statusline と同じ丸めで書く。
// 上限（context の窓）は会話の記録に無いので、使用率にはしない。lib/handoff-proposal.ts の formatTokens と揃える
/**
 * @param {unknown} tokens
 * @returns {string}
 */
export function contextLabel(tokens) {
  if (typeof tokens !== "number") return "";
  if (tokens >= 100000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${Math.round(tokens / 100) / 10}k`;
  return String(tokens);
}

// 一覧のヘッダに出す umbrella（project.json の umbrella と、bin/umbrella が登録した時点の題名）。無ければ空文字
/**
 * @param {{ umbrella?: unknown, umbrellaTitle?: unknown } | null | undefined} config
 * @returns {string}
 */
export function umbrellaLabel(config) {
  if (typeof config?.umbrella !== "string") return "";
  return [config.umbrella, typeof config.umbrellaTitle === "string" ? config.umbrellaTitle : ""].filter(Boolean).join(" ");
}

/**
 * @param {number} ms
 * @returns {string}
 */
export function age(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// 自律的にやってよいこと・確認すること。全 project 共通は ~/.config/local-projects/ の coordinator-rules.md と thread-rules.md、
// repo 固有は <repo の元の checkout> の置き場（.local/local-projects/）の下の POLICY_FILES（policyPathOf）。
// どれも見出し 2 つの Markdown で、user が手で書く
export const POLICY_ALLOW = "自律的にやってよいこと";
export const POLICY_CONFIRM = "確認すること";
export const POLICY_FILES = [
  { file: "repo-coordinator-rules.md", label: "coordinator 用" },
  { file: "repo-thread-rules.md", label: "thread 用" },
];

// repo 固有の決まりのファイルのパス。thread の prompt（bin/render-prompt.ts）と一覧の方針（herdr-mod）が同じパスを読む
/**
 * @param {string} repo
 * @param {string} file
 * @returns {string}
 */
export function policyPathOf(repo, file) {
  return `${repo}/.local/local-projects/${file}`;
}

// policyPathOf のパスを read（無ければ null を返す読み方）で読む。中身があればその文字、無ければ null
/**
 * @param {(path: string) => Promise<string | null>} read
 * @param {string} repo
 * @param {string} file
 * @returns {Promise<string | null>}
 */
export async function readPolicyText(read, repo, file) {
  return read(policyPathOf(repo, file));
}

// 見出しの行なら [深さ, 文字]、そうでなければ null
/**
 * @param {string} line
 * @returns {[number, string] | null}
 */
function headingOf(line) {
  const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
  return m ? [m[1].length, m[2]] : null;
}

// 欄の本文の行を項目にする。「- 」「* 」「1. 」で始まる行が 1 項目で、字下げした続きの行はその項目に足す。箇条書きでない行も 1 項目にする
/**
 * @param {string[]} lines
 * @returns {string[]}
 */
function itemsOf(lines) {
  /** @type {string[]} */
  const items = [];
  for (const line of lines) {
    // 欄の中の小見出しは項目にしない（下の項目は拾う）
    if (!line.trim() || headingOf(line)) continue;
    const bullet = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) items.push(bullet[1].trim());
    else if (/^\s/.test(line) && items.length) items[items.length - 1] += ` ${line.trim()}`;
    else items.push(line.trim());
  }
  return items.filter(Boolean);
}

// 「## <title>」の下の行（次の ## か # まで）。見出しが無ければ空
/**
 * @param {string[]} lines
 * @param {string} title
 * @returns {string[]}
 */
function sectionLines(lines, title) {
  const start = lines.findIndex((line) => {
    const h = headingOf(line);
    return h && h[0] === 2 && h[1] === title;
  });
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => {
    const h = headingOf(line);
    return h && h[0] <= 2;
  });
  return end < 0 ? rest : rest.slice(0, end);
}

// 決まりのファイルの中身（無ければ null）から 2 つの欄の項目を取る。<!-- --> の中（雛形の説明と例）は数えない
/**
 * @param {unknown} text
 * @returns {Rules}
 */
export function rulesOf(text) {
  if (typeof text !== "string") return { allow: [], confirm: [] };
  const lines = text.replace(/<!--[\s\S]*?(-->|$)/g, "").split("\n");
  return { allow: itemsOf(sectionLines(lines, POLICY_ALLOW)), confirm: itemsOf(sectionLines(lines, POLICY_CONFIRM)) };
}

// project が扱う repo の元の checkout。project を置いた repo（<repo>/.local/local-projects/<名前>）を先頭に、
// thread の worktrees.txt に記録された worktree（<repo>=tmp-<slug>）の元の repo を、出てきた順に重ねずに並べる
/**
 * @param {string} project
 * @param {(string | null)[]} worktreeTexts
 * @returns {string[]}
 */
export function policyReposOf(project, worktreeTexts) {
  const repos = [project.replace(/\/\.local\/local-projects\/[^/]+\/?$/, "")];
  for (const text of worktreeTexts) {
    for (const line of (text ?? "").split("\n")) {
      const path = line.trim().replace(/\/+$/, "");
      if (!path.startsWith("/")) continue;
      const slash = path.lastIndexOf("/");
      const name = path.slice(slash + 1);
      const repo = name.includes("=") ? path.slice(0, slash + 1) + name.slice(0, name.indexOf("=")) : path;
      if (!repos.includes(repo)) repos.push(repo);
    }
  }
  return repos;
}

/**
 * @param {Rules[]} policies
 * @returns {number}
 */
export function policyCount(policies) {
  return policies.reduce((n, p) => n + p.allow.length + p.confirm.length, 0);
}

/**
 * @param {number} count
 * @returns {string}
 */
export function policyLabel(count) {
  return count > 0 ? `方針 ${count}` : "方針 未設定";
}
