// host の約束（core/src/lib/host.ts の HostDriver）の Tern 版。中核は host/hosts.json の登録からこの module の default を読み込む。
// 各関数の約束は HostDriver の説明のとおりで、ここには Tern での実現の仕方だけを書く。いまは読み取り・起動・停止・送信の操作、
// 一覧の変化の受け取り（hostTerminals・hostEvents）、一覧を隣に開く・thread の画面を開く・隠す操作を持つ。
// 失敗の理由は tern が stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）。
// 中核の host.ts は型だけを import する（hc 版と同じく、中核が読み込む途中で循環させないため）。
// 中核の部品を実行時に import するのは core/src/lib/host-api.ts だけにする（hc 版と同じ）。hc 版の関数は import しない（host の実装どうしは独立）
import { type ChildProcess, type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { CHILD_MAX_BUFFER } from "../../../core/src/lib/host-api.ts";
import type { HostCaptured, HostDone, HostDriver, HostFailure, ListTerminal, TerminalsRead } from "../../../core/src/lib/host.ts";

// hostLaunch が、起動した thread のタブ名に thread.session=<会話の id> の印として付ける。退避中（park）のブロックのタブ名は
// tern ls --json に出ないので、hostFind は起動のコマンドの文字列でも探す
const HOST_SESSION_LABEL = "thread.session";

// Tern の agents の state から、中核の使い手（state.js・watch.ts・message.ts など）が比べる agent の状態への読み替え。
// exited はここに入れず、terminal が終わった（state が finished）として扱う
const STATUS_OF_AGENT = new Map<unknown, string>([
  ["working", "working"],
  ["waiting_input", "blocked"],
  ["idle", "idle"],
]);

// hostEvents が受ける events の種類。pane_exited は --filter に名前を入れたときだけ流れる（Tern 1.0.4 の実機で確かめた）。
// 一覧を変えない種類（client_*・layout_changed・title_changed・cwd_changed）は入れない
const EVENT_KINDS = "status_changed,pane_spawned,pane_exited,pane_closed,pane_hibernated";

// project の場所（usePlace で渡されたウィンドウのキー）。tern のコマンドは 1 つのウィンドウのセッションだけを見て、--window が
// 無ければ TERN_PANE のウィンドウ、それも無ければ最初のウィンドウに当たる。一覧のプラグインが起こすプロセスは TERN_PANE が空なので、
// 2 つ目以降のウィンドウで開いた project のブロックが見えない。1 つの project の操作をどの呼び出し元からも同じウィンドウに当てるため、
// 場所があれば TERN_PANE があっても付ける
let place: string | null = null;

function detect(): boolean {
  return (process.env.TERN_PANE ?? "") !== "";
}

function hostName(): string {
  return "tern";
}

// 空文字列も最初のウィンドウのキーなので、無いことと分ける
function hostPlace(): string | null {
  return process.env.TERN_WINDOW_KEY ?? null;
}

function usePlace(next: string | null): void {
  place = next;
}

// --window はサブコマンドの後ろにしか置けず（Tern 1.0.4）、-- の後ろに置くと起動するコマンドの引数になる
function withPlace(args: string[]): string[] {
  if (place === null) return args;
  const at = args.indexOf("--");
  return at === -1 ? [...args, "--window", place] : [...args.slice(0, at), "--window", place, ...args.slice(at)];
}

// --window のキーのウィンドウが無いとき tern が stderr に出す文の頭（Tern 1.0.4 の実機:
// `no window has key 2; window keys: "" (the first)`。終了コードは 1 で、ほかの失敗と見分けられない）
const PLACE_MISSING = "no window has key";

function hostPlaceMissing(): string | null {
  if (place === null) return null;
  const { code, stderr } = tern(["ls", "--json"], "ignore", "pipe");
  return code !== 0 && stderr.includes(PLACE_MISSING) ? stderr.replace(/\n+$/, "") : null;
}

// 利用者がシェルで打つ文字列に付ける --window
function placeOption(): string {
  return place === null ? "" : ` --window '${place.replaceAll("'", `'\\''`)}'`;
}

function hostStopCommand(terminal: string): string {
  return `tern close ${terminal}${placeOption()}`;
}

// 退避中のブロックはタブ名が読めないので、印ではなく会話の id そのもので探させる（起動のコマンドの文字列に入っている）。
// tern ls --json は整形された複数行の JSON で、grep では止めるのに要るブロックの番号が出ないので、jq で番号だけを出す
function hostFindCommand(session: string): string {
  return `tern ls --json${placeOption()} | jq -r '.sessions[] | (.tabs[].blocks[], .parked[]) | select((.command // "") | contains("${session}")) | .id'`;
}

// Tern の CLI は PATH に無いことが多い（/Applications/Tern.app/Contents/MacOS/tern）。Tern の pane の中では TERN_EXE に入っている
function ternExe(): string {
  const exe = process.env.TERN_EXE ?? "";
  return exe === "" ? "tern" : exe;
}

function tern(
  args: string[],
  stdout: "pipe" | "ignore" | "inherit",
  stderr: "pipe" | "inherit" | "ignore" = "inherit",
): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(ternExe(), withPlace(args), {
    stdio: ["ignore", stdout, stderr],
    encoding: "utf8",
    maxBuffer: CHILD_MAX_BUFFER,
  });
  if (result.error) throw result.error;
  // bash と同じく、signal で終わったら 128 + 番号
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  return { code, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function done(code: number): HostDone {
  return code === 0 ? { ok: true } : { ok: false, code };
}

// hc 版の hcCaptured と同じ形。stdout と stderr は別のパイプで受けるので、stdout の後に stderr を並べる（出た順は保たない）
function ternCaptured(args: string[]): HostCaptured {
  const { code, stdout, stderr } = tern(args, "pipe", "pipe");
  return code === 0 ? { ok: true } : { ok: false, code, output: `${stdout}${stderr}`.replace(/\n+$/, "") };
}

// 待つ間に止められる tern（hostTerminals・hostEvents）は、プロセスのまとまりを分けて起こし、まとまりごと止める。
// tern が起こした子を残さないため
function spawnGroup(args: string[]): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(ternExe(), withPlace(args), { stdio: ["ignore", "pipe", "pipe"], detached: true });
}

function stopGroup(child: ChildProcess): void {
  // pid が無いのは起動できなかったとき。止めるプロセスが無い
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (e) {
    // どちらも止めるプロセスが残っていない。macOS は、終わったがまだ回収していない（zombie の）tern だけのまとまりには EPERM を返す
    if (!["ESRCH", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
  }
}

// tern を起こして stdout・stderr・終了コードを受ける。signal で止められたら、まとまりごと止めて終わりを待たずに null
function ternAsync(args: string[], signal: AbortSignal): Promise<{ code: number; stdout: string; stderr: string } | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const child = spawnGroup(args);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (s: string) => {
      stdout += s;
    });
    child.stderr.setEncoding("utf8").on("data", (s: string) => {
      stderr += s;
    });
    const abort = () => {
      stopGroup(child);
      resolve(null);
    };
    signal.addEventListener("abort", abort, { once: true });
    child.on("error", (e) => {
      signal.removeEventListener("abort", abort);
      reject(e);
    });
    child.on("close", (code, killed) => {
      signal.removeEventListener("abort", abort);
      resolve({ code: code ?? 128 + (killed === null ? 0 : constants.signals[killed]), stdout, stderr });
    });
  });
}

function hostSelf(): string | null {
  const self = process.env.TERN_PANE ?? "";
  if (self === "") {
    console.error("Tern の pane の中で実行してください（TERN_PANE がありません）");
    return null;
  }
  return self;
}

// --- Tern に固有の読み替え（Tern の JSON の形を知るのはここだけ）

type TernBlock = { id?: unknown; live?: unknown; exited?: unknown; cwd?: unknown; command?: unknown };
type TernSession = { id?: unknown; tabs?: { name?: unknown; blocks?: TernBlock[] }[]; parked?: TernBlock[] };
type TernAgent = { pane?: unknown; state?: unknown };

// hostGet が返す様子。中核の使い手が読む欄（.state・.cwd・.status.state・.foreground.argv）を hc get の形にそろえる
type TerminalView = {
  address: string;
  state: "live" | "finished";
  cwd: string | null;
  status: { state: string } | null;
  foreground: { argv: unknown } | null;
};

// tern の出力の JSON から field の配列を取り出す（field が null なら出力そのものが配列。tern agents --json は最上位が配列で、
// Tern 1.0.4 の実機で確かめた）。読めない・形が違う出力は理由を返す
function ternItems(args: string[], field: string | null, stdout: string): { ok: true; items: unknown[] } | { ok: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: `tern ${args.join(" ")} の出力を JSON として読めません: ${stdout.slice(0, 200)}` };
  }
  const items = field === null ? parsed : typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)[field] : undefined;
  if (!Array.isArray(items)) {
    const what = field === null ? "が配列ではありません" : `に ${field} の配列がありません`;
    return { ok: false, reason: `tern ${args.join(" ")} の出力${what}: ${stdout.slice(0, 200)}` };
  }
  return { ok: true, items };
}

// 同期で読む操作（hostGet・hostStatus）の形。読めない・形が違う出力は、hc 版の hostStatus と同じく理由を出して
// 終了コード 2（jq が読めない入力で返す値）の失敗にする。stderr が ignore なら理由も出さない
function ternArray(args: string[], field: string | null, stderr: "inherit" | "ignore"): { ok: true; items: unknown[] } | HostFailure {
  const { code, stdout } = tern(args, "pipe", stderr);
  if (code !== 0) return { ok: false, code };
  const read = ternItems(args, field, stdout);
  if (!read.ok) {
    if (stderr === "inherit") console.error(read.reason);
    return { ok: false, code: 2 };
  }
  return read;
}

// 退避中（park）のブロックはタブの blocks から消え、セッションの parked に同じ形で入る。detached は形を確かめていないので読まない
function blocksOf(session: TernSession): TernBlock[] {
  return [...(session.tabs ?? []).flatMap((tab) => tab.blocks ?? []), ...(session.parked ?? [])];
}

// live はブロックが残っていることで、プログラムが動いているかは exited が null か。--keep-open で起動して終わったブロックは
// live が true のまま exited が終了コードになる（Tern 1.0.4 の実機で確かめた）
function blockState(block: TernBlock): "live" | "finished" {
  return block.live === true && block.exited === null ? "live" : "finished";
}

function cwdOf(block: TernBlock): string | null {
  return typeof block.cwd === "string" ? block.cwd : null;
}

// ls のブロックと agents から、一覧の形の様子にする。agents に出るのは引数で起動したブロックの agent だけで、シェルの中で起動した
// Claude Code（pj open の coordinator）は出ない（status は null）。tern agents --json に outcome は無いので error は読めない
function terminalOf(block: TernBlock, agents: TernAgent[]): ListTerminal & { state: "live" | "finished" } {
  const address = String(block.id);
  const cwd = cwdOf(block);
  const agent = agents.find((a) => String(a.pane) === address);
  if (agent?.state === "exited") return { address, state: "finished", status: null, cwd };
  return { address, state: blockState(block), status: STATUS_OF_AGENT.get(agent?.state) ?? null, cwd };
}

// ls・agents・process を順に読んで、ブロックの様子にする。process は動いているブロックでだけ読む（終わったブロックに前面は無い）
function viewOf(terminal: string, stderr: "inherit" | "ignore"): { ok: true; view: TerminalView } | HostFailure {
  const listed = ternArray(["ls", "--json"], "sessions", stderr);
  if (!listed.ok) return listed;
  const block = (listed.items as TernSession[]).flatMap(blocksOf).find((b) => String(b.id) === terminal);
  if (block === undefined) {
    if (stderr === "inherit") console.error(`Tern に ${terminal} のブロックがありません`);
    return { ok: false, code: 3 };
  }
  const agents = ternArray(["agents", "--json"], null, stderr);
  if (!agents.ok) return agents;
  const { state, status, cwd } = terminalOf(block, agents.items as TernAgent[]);

  let foreground: TerminalView["foreground"] = null;
  if (state === "live") {
    const { code, stdout } = tern(["process", terminal, "--json"], "pipe", stderr);
    if (code !== 0) return { ok: false, code };
    let parsed: { foreground?: { argv?: unknown } | null } | null = null;
    try {
      const value: unknown = JSON.parse(stdout);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) parsed = value;
    } catch {
      // 下で、オブジェクトでない出力と同じ失敗にする
    }
    if (parsed === null) {
      if (stderr === "inherit") console.error(`tern process ${terminal} --json の出力を JSON のオブジェクトとして読めません: ${stdout.slice(0, 200)}`);
      return { ok: false, code: 2 };
    }
    foreground = parsed.foreground ? { argv: parsed.foreground.argv } : null;
  }
  return { ok: true, view: { address: terminal, state, cwd, status: status === null ? null : { state: status }, foreground } };
}

function hostGet(terminal: string, stderr: "inherit" | "ignore" = "inherit"): { ok: true; json: string } | HostFailure {
  const got = viewOf(terminal, stderr);
  return got.ok ? { ok: true, json: JSON.stringify(got.view) } : got;
}

// tern events の購読の時点の行の束には終わりの印が無いので、そのブロックの行がこの時間までに来なければ読みやめる
const EVENTS_STATUS_LIMIT_MS = 2000;

// tern events --filter status_changed を購読し、そのブロックの行が来たらその state と outcome（JSON）を stdout に出して購読を止める。
// 来なければ EVENTS_STATUS_LIMIT_MS で何も出さずに止める。hostStatus は同期の関数なので、spawnSync の timeout で読みやめると
// 毎回上限まで待つ。行が来た時点で止めるために、この小さな子を spawnSync で起こす。
// 引数: <tern の実行ファイル> <ブロック> <上限のミリ秒> <tern に渡す引数の JSON>（場所の --window を共通の withPlace で付けるため）
const STATUS_FROM_EVENTS = `
const [exe, pane, limitMs, args] = process.argv.slice(-4);
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const child = spawn(exe, JSON.parse(args), { stdio: ["ignore", "pipe", "inherit"] });
const finish = (code, state) => {
  if (state !== undefined) process.stdout.write(JSON.stringify(state));
  child.kill();
  process.exit(code);
};
setTimeout(() => finish(0), Number(limitMs));
child.on("error", (e) => {
  console.error(e.message);
  finish(1);
});
createInterface({ input: child.stdout }).on("line", (line) => {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (event !== null && typeof event === "object" && String(event.pane) === pane) finish(0, { state: event.state ?? null, outcome: event.outcome ?? null });
});
child.on("close", (code) => finish(code ?? 1));
`;

// 引数で起動したブロックの状態は tern agents --json の 1 回で読む（退避中のブロックも出る）。シェルの中で起動した Claude Code
// （pj open の coordinator）は tern agents に出ないので、tern events の購読の時点の行から読む。その行は agent でない素のシェルでも
// idle で出るので、idle は「agent が待機中」とも「agent が動いていない」とも読める（idle で送ると決める呼び出し元は、先に
// isAgentWith で前面を確かめている）。どちらにも無いブロック（無くなったブロックを含む）は空
function hostStatus(terminal: string): { ok: true; status: string } | HostFailure {
  const agents = ternArray(["agents", "--json"], null, "inherit");
  if (!agents.ok) return agents;
  const agent = (agents.items as TernAgent[]).find((a) => String(a.pane) === terminal);
  if (agent !== undefined) return { ok: true, status: STATUS_OF_AGENT.get(agent.state) ?? "" };
  const exe = process.env.TERN_EXE ?? "";
  const result = spawnSync(process.execPath, ["-e", STATUS_FROM_EVENTS, exe === "" ? "tern" : exe, terminal, String(EVENTS_STATUS_LIMIT_MS), JSON.stringify(withPlace(["events", "--filter", "status_changed"]))], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  if (code !== 0) return { ok: false, code };
  if (result.stdout === "") return { ok: true, status: "" };
  // 一覧（hostEvents）と同じ読み替えにする。idle の outcome が error なら error
  const event = JSON.parse(result.stdout) as { state: unknown; outcome: unknown };
  return { ok: true, status: statusOfEvent(event.state, event.outcome) ?? "" };
}

function hostScreen(terminal: string): { ok: true; screen: string } | HostFailure {
  const { code, stdout } = tern(["capture", terminal], "pipe");
  return code === 0 ? { ok: true, screen: stdout } : { ok: false, code };
}

// 時間切れは 124 で終わる
function hostWait(terminal: string, seconds: number): { ok: true } | HostFailure {
  const { code } = tern(["agents", "wait", terminal, "--until", "idle,waiting_input", "--timeout", String(seconds)], "ignore");
  return code === 0 ? { ok: true } : { ok: false, code };
}

// tern send は人の打鍵を待たず、入力欄の今の中身の後ろに足す。人の書きかけの待ちは中核の送る関数がする
const sendWaitsForTyping = false;

// Tern には pane どうしの親子の仕組みが無く、thread の終了も許可待ちも coordinator に知らせない。見張りの監視の部品が知らせる
const notifiesParent = false;

function hostKeys(terminal: string, key: string): HostDone {
  const { code } = tern(["send", terminal, "keys", key], "ignore");
  return code === 0 ? { ok: true } : { ok: false, code };
}

// text の中の改行は送信ではなく入力欄の改行になるので、本文を入れてから Enter を押す
function hostSend(terminal: string, text: string, wait?: number): HostDone {
  const typed = tern(["send", terminal, "text", text], "ignore");
  if (typed.code !== 0) return { ok: false, code: typed.code };
  const entered = hostKeys(terminal, "Enter");
  if (!entered.ok || wait === undefined) return entered;
  return hostWait(terminal, wait);
}

// 渡した数によらず、ls と agents を 1 回ずつ並べて読む。hc 版と同じく、終わったブロックも返す。
// 出力が JSON でない・形が違うときは、失敗を返さずに投げる
async function hostTerminals(addresses: string[], timeoutMs: number): Promise<TerminalsRead> {
  if (addresses.length === 0) return { ok: true, terminals: [] };
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  try {
    const lsArgs = ["ls", "--json"];
    const agentsArgs = ["agents", "--json"];
    const [listed, agents] = await Promise.all([ternAsync(lsArgs, timeout.signal), ternAsync(agentsArgs, timeout.signal)]);
    if (listed === null || agents === null) return { ok: false, reason: `${timeoutMs / 1000} 秒待っても応答がありませんでした` };
    for (const r of [listed, agents]) {
      if (r.code !== 0) return { ok: false, reason: r.stderr.trim() || `終了コード ${r.code}` };
    }
    const sessions = ternItems(lsArgs, "sessions", listed.stdout);
    if (!sessions.ok) throw new Error(sessions.reason);
    const agentItems = ternItems(agentsArgs, null, agents.stdout);
    if (!agentItems.ok) throw new Error(agentItems.reason);
    const wanted = new Set(addresses);
    return {
      ok: true,
      terminals: (sessions.items as TernSession[])
        .flatMap(blocksOf)
        .filter((b) => wanted.has(String(b.id)))
        .map((b) => terminalOf(b, agentItems.items as TernAgent[])),
    };
  } finally {
    clearTimeout(timer);
  }
}

// status_changed の state（と outcome）から、中核の使い手が比べる agent の状態への読み替え（tern docs scripts/terminal の表の逆）。
// state.js の groupOf は blocked を許可待ち、error をエラーに入れる
function statusOfEvent(state: unknown, outcome: unknown): string | null {
  if (state === "working") return "working";
  if (state === "waiting_input") return "blocked";
  if (state === "idle") return outcome === "error" ? "error" : "idle";
  return null;
}

// hostEvents の表。blocks は最後に当てた tern ls --json の結果（まだ当てていなければ null）。statuses は status_changed で受けた状態で、
// blocks にまだ無いブロックの分も持つ（購読の直後の行は最初の ls の結果より先に届く）。exited・closed は events で終わった・閉じたと
// 受けたブロックで、後から届いた古い ls の結果（閉じる前に読んだもの）が、動いている・ある、と書き戻さないために持つ
// （Tern のブロックの番号は使い回されない前提）
export type TernTable = {
  blocks: Map<string, { state: "live" | "finished"; cwd: string | null }> | null;
  statuses: Map<string, string | null>;
  exited: Set<string>;
  closed: Set<string>;
};

export function emptyTernTable(): TernTable {
  return { blocks: null, statuses: new Map(), exited: new Set(), closed: new Set() };
}

// 表に tern ls --json のブロックを当てた新しい表。ブロックの state と cwd を置き換え、status は events から来たものを残す
export function applyTernLs(table: TernTable, blocks: TernBlock[]): TernTable {
  const next = new Map<string, { state: "live" | "finished"; cwd: string | null }>();
  for (const block of blocks) {
    const address = String(block.id);
    if (!table.closed.has(address)) next.set(address, { state: blockState(block), cwd: cwdOf(block) });
  }
  return { ...table, blocks: next };
}

// 表に tern events の 1 行を当てた新しい表。reread は tern ls --json を読み直す印（pane_spawned の行は cwd を持たない）。
// 一覧を変えない種類と、pane の無い行は表をそのまま返す
export function applyTernEvent(table: TernTable, msg: unknown): { table: TernTable; reread: boolean } {
  const m = msg as { event?: unknown; pane?: unknown; state?: unknown; outcome?: unknown } | null;
  if (m?.pane === undefined || m.pane === null) return { table, reread: false };
  const pane = String(m.pane);
  switch (m.event) {
    case "status_changed":
      return { table: { ...table, statuses: new Map(table.statuses).set(pane, statusOfEvent(m.state, m.outcome)) }, reread: false };
    case "pane_exited":
      return { table: { ...table, exited: new Set(table.exited).add(pane) }, reread: false };
    case "pane_closed": {
      const blocks = table.blocks === null ? null : new Map(table.blocks);
      blocks?.delete(pane);
      const statuses = new Map(table.statuses);
      statuses.delete(pane);
      return { table: { ...table, blocks, statuses, closed: new Set(table.closed).add(pane) }, reread: false };
    }
    // 眠った pane は、Tern が最後の状態を残すことがある
    case "pane_hibernated":
      return { table: { ...table, statuses: new Map(table.statuses).set(pane, null) }, reread: false };
    case "pane_spawned":
      return { table, reread: true };
    default:
      return { table, reread: false };
  }
}

// 表の一覧（hostTerminals と同じ形）。ls の結果をまだ当てていなければ null。終わったと events で受けたブロックは、hc の finished と
// 同じく status を null にする
export function terminalsOfTable(table: TernTable): ListTerminal[] | null {
  if (table.blocks === null) return null;
  return [...table.blocks].map(([address, block]) =>
    table.exited.has(address)
      ? { address, state: "finished", status: null, cwd: block.cwd }
      : { address, state: block.state, status: table.statuses.get(address) ?? null, cwd: block.cwd }
  );
}

// tern events の行と tern ls --json のブロックを順に受け、最初の ls の結果を当てた後から、一覧が前に返したものと変わったときだけ
// 一覧を返す（hc 版と同じく JSON の文字列で比べる）。JSON として読めない行は理由を stderr に出して飛ばす。hostEvents が使う
export function ternEventsReader(): {
  event(line: string): { changed: ListTerminal[] | null; reread: boolean };
  listing(blocks: TernBlock[]): ListTerminal[] | null;
} {
  let table = emptyTernTable();
  let last: string | null = null;
  const changed = (): ListTerminal[] | null => {
    const terminals = terminalsOfTable(table);
    if (terminals === null) return null;
    const out = JSON.stringify(terminals);
    if (out === last) return null;
    last = out;
    return terminals;
  };
  return {
    event(line) {
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        console.error(`tern events の行を JSON として読めません: ${line.slice(0, 200)}`);
        return { changed: null, reread: false };
      }
      const applied = applyTernEvent(table, msg);
      table = applied.table;
      return { changed: changed(), reread: applied.reread };
    },
    listing(blocks) {
      table = applyTernLs(table, blocks);
      return changed();
    },
  };
}

// 先に events を起こして行を受け始め、次に ls を読む（読む前に起きた変化を取りこぼさないため）。tern events は終わらずに流し続ける
// ものなので、0 で終わっても失敗（1）にする。ls が失敗したら events を止め、ls の終了コード（読めない形は 2）と理由で終える
// （呼び出し側がつなぎ直す）
function hostEvents(onChange: (terminals: ListTerminal[]) => void): { done: Promise<{ code: number; reason: string }>; stop(): void } {
  const events = spawnGroup(["events", "--filter", EVENT_KINDS]);
  const listing = new AbortController();
  const read = ternEventsReader();
  let finish!: (result: { code: number; reason: string }) => void;
  let fail!: (e: Error) => void;
  const done = new Promise<{ code: number; reason: string }>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const stop = () => {
    stopGroup(events);
    listing.abort();
  };

  // 読んでいる間に来た読み直しは、読み終えた後の 1 回にまとめる
  let reading = false;
  let again = false;
  const relist = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      const args = ["ls", "--json"];
      const got = await ternAsync(args, listing.signal);
      // 止められた
      if (got === null) return;
      if (got.code !== 0) {
        stop();
        finish({ code: got.code, reason: got.stderr.trim().split("\n").pop() || `終了コード ${got.code}` });
        return;
      }
      const sessions = ternItems(args, "sessions", got.stdout);
      if (!sessions.ok) {
        stop();
        finish({ code: 2, reason: sessions.reason });
        return;
      }
      const changed = read.listing((sessions.items as TernSession[]).flatMap(blocksOf));
      if (changed !== null) onChange(changed);
    } while (again);
    reading = false;
  };

  createInterface({ input: events.stdout }).on("line", (line) => {
    const { changed, reread } = read.event(line);
    if (changed !== null) onChange(changed);
    if (reread) relist().catch(fail);
  });
  let reason = "";
  createInterface({ input: events.stderr }).on("line", (line) => {
    reason = line;
    process.stderr.write(`${line}\n`);
  });
  events.on("error", fail);
  events.on("close", (code) => finish({ code: code === null || code === 0 ? 1 : code, reason }));
  relist().catch(fail);
  return { done, stop };
}

// ls の失敗の理由（tern の stderr か ternArray の文）は stderr に流れているので、返す文はそこを指す
function lsFailed(code: number): string {
  return `Tern の一覧（tern ls --json）を読めませんでした（終了コード ${code}。理由は上の出力）`;
}

// thread は coordinator と同じセッションに置き、すぐタブから外す（park）。coordinator のセッションは、呼び出し元の TERN_PANE
// （coordinator の Bash とその補助は coordinator の pane を受け継ぐ）が属するセッションで、表示中のセッションには倒さない。
// park の失敗と、その扱い（タブのまま置く）は中核に持たせない（中核に Tern の名前を書かないため）
function hostLaunch(cwd: string, session: string, argv: string[]): { ok: true; address: string } | { ok: false; output: string } {
  const pane = process.env.TERN_PANE ?? "";
  if (pane === "") {
    return { ok: false, output: "Tern の pane の中で実行してください（TERN_PANE がありません）。thread を置く coordinator のセッションを決められません" };
  }
  const listed = ternArray(["ls", "--json"], "sessions", "inherit");
  if (!listed.ok) return { ok: false, output: lsFailed(listed.code) };
  const owner = (listed.items as TernSession[]).find((s) => blocksOf(s).some((b) => String(b.id) === pane));
  if (owner === undefined) return { ok: false, output: `Tern の一覧に、この pane（${pane}）を含むセッションがありません` };

  const created = tern(["new", "tab", String(owner.id), "--cwd", cwd, "--json", "--", ...argv], "pipe");
  let block: string | null = null;
  if (created.code === 0) {
    try {
      const id = (JSON.parse(created.stdout) as { block?: unknown } | null)?.block;
      if (typeof id === "number") block = String(id);
    } catch {
      // 読めない出力は、下で番号の無い出力と同じ失敗にする
    }
  }
  if (block === null) return { ok: false, output: created.stdout.replace(/\n+$/, "") };

  const renamed = tern(["rename", block, `${HOST_SESSION_LABEL}=${session}`, "--json"], "ignore");
  // ブロックは作られている。中核の stopUnconfirmedLaunch が hostFind（起動のコマンドの文字列で当たる）で探して止める
  if (renamed.code !== 0) return { ok: false, output: `Tern でタブに会話の id の印を付けられませんでした（終了コード ${renamed.code}）` };

  // ブロックのセッションを表示できるウィンドウが無いと park は失敗する。thread を起動できないより、タブが 1 つ増える方が損が小さい
  const parked = tern(["park", block, "--json"], "pipe", "pipe");
  if (parked.code !== 0) {
    console.error(`Tern でタブから外せなかったので、thread はタブのまま置きます: ${ternReason(parked)}`);
  }
  return { ok: true, address: block };
}

// Tern にはブロックどうしの寿命を結ぶ仕組みが無いので、ブロックを作らずに裏のプロセスとして起こす。いまの使い手（見張り・引き継ぎの
// 補助）はどれも自分で終わる。呼び出し元（coordinator の Bash ツール）が終わっても残るよう、プロセスのまとまりを分ける。
// 補助の出力は捨てる（hc 版は terminal に残ったが、Tern ではブロックを作らないので出す先が無い）。rm は残る terminal が無いので使わない
function hostRunChild(cwd: string, argv: string[]): HostDone {
  const child = spawn(argv[0], argv.slice(1), { cwd, detached: true, stdio: "ignore" });
  if (child.pid === undefined) {
    // 詳しい理由（ENOENT など）は error のイベントで後から来る。リスナーが無いと未処理の error でプロセスが落ちる
    child.once("error", (e) => console.error(`${argv[0]} を起動できなかった理由: ${e.message}`));
    console.error(`${argv[0]} を ${cwd} で起動できませんでした（コマンドか作業フォルダがありません）`);
    return { ok: false, code: 127 };
  }
  child.unref();
  return { ok: true };
}

function hostFind(session: string): { ok: true; addresses: string[] } | HostFailure {
  const listed = ternArray(["ls", "--json"], "sessions", "inherit");
  if (!listed.ok) return listed;
  const label = `${HOST_SESSION_LABEL}=${session}`;
  const launchedFor = (command: unknown) =>
    typeof command === "string" && (command.includes(`--session-id ${session}`) || command.includes(`--resume ${session}`));
  const found = new Set<string>();
  for (const s of listed.items as TernSession[]) {
    for (const tab of s.tabs ?? []) {
      for (const b of tab.blocks ?? []) if (tab.name === label || launchedFor(b.command)) found.add(String(b.id));
    }
    // 退避中のブロックのタブ名は ls に出ない
    for (const b of s.parked ?? []) if (launchedFor(b.command)) found.add(String(b.id));
  }
  return { ok: true, addresses: [...found] };
}

// 作業中・退避中の Claude Code のブロックでも、確認のダイアログ無しに閉じる（Tern 1.0.4 の実機。ただし表示されていないセッションで確かめた）
function hostKill(terminal: string, stdout: "inherit" | "ignore" = "inherit"): HostDone {
  return done(tern(["close", terminal, "--json"], stdout).code);
}

// Tern は止めたブロックの終了を親に知らせないので、止めるだけでよい（coordinator は使わない）
function hostKillQuietly(terminal: string): HostCaptured {
  return ternCaptured(["close", terminal, "--json"]);
}

// Tern は閉じたブロックを残さないので、hostKillQuietly の後はもう無い。残るのは 0 でない終了コードで終わったブロックだけ
function hostRemoveCaptured(terminal: string): HostCaptured {
  const listed = ternArray(["ls", "--json"], "sessions", "inherit");
  if (!listed.ok) return { ok: false, code: listed.code, output: lsFailed(listed.code) };
  if (!(listed.items as TernSession[]).flatMap(blocksOf).some((b) => String(b.id) === terminal)) return { ok: true };
  return ternCaptured(["close", terminal, "--json"]);
}

// ブロックがセッションのどこにあるか。タブにあれば "tab"、退避中（park）なら "parked"。どこにも無ければ理由を出して 3
function placeOfBlock(terminal: string): { ok: true; at: "tab" | "parked" } | HostFailure {
  const listed = ternArray(["ls", "--json"], "sessions", "inherit");
  if (!listed.ok) return listed;
  for (const session of listed.items as TernSession[]) {
    if ((session.parked ?? []).some((b) => String(b.id) === terminal)) return { ok: true, at: "parked" };
    if ((session.tabs ?? []).some((tab) => (tab.blocks ?? []).some((b) => String(b.id) === terminal))) return { ok: true, at: "tab" };
  }
  console.error(`Tern に ${terminal} のブロックがありません`);
  return { ok: false, code: 3 };
}

// 呼び出し元の pane に画面を出すのではなく、ウィンドウの表示を thread のタブに切り替えてすぐ戻る。退避中なら、セッションを省いた
// unpark が退避元（coordinator のセッション）の末尾のタブに戻して表示する
function hostAttach(terminal: string): HostDone {
  const found = placeOfBlock(terminal);
  if (!found.ok) return found;
  return done(tern([found.at === "parked" ? "unpark" : "focus", terminal, "--json"], "ignore").code);
}

function hostHide(terminal: string): HostDone {
  const found = placeOfBlock(terminal);
  if (!found.ok) return found;
  if (found.at === "parked") return { ok: true };
  return done(tern(["park", terminal, "--json"], "ignore").code);
}

// 一覧の TUI は repo の tui/ にある。symlink を通したパスから呼んでも、このファイルの実体から 3 つ上をたどる（hc 版と同じ）
function repoDir(): string {
  return resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "../../..");
}

// 失敗した tern の理由。stderr の最後の空でない行、無ければ終了コード
function ternReason(result: { code: number; stderr: string }): string {
  return result.stderr.split("\n").filter((line) => line.trim() !== "").at(-1) ?? `終了コード ${result.code}`;
}

// hc 版の open-list と同じく、前の一覧を閉じ（もう無いブロックなら失敗するが、それでよい）、coordinator の右に割って開き、
// 割ると新しいブロックに移るフォーカスを coordinator に戻す。新しいブロックは login shell の PATH を持つので node は名前のまま呼ぶ
// 一覧を開けなくても project は開く（約束）ので、tern を起動できないときも投げずに理由を出して null
function hostOpenList(projectDir: string, coordinator: string, previousPane: string): string | null {
  let split: ReturnType<typeof tern>;
  try {
    if (previousPane !== "") tern(["close", previousPane, "--json"], "pipe", "pipe");
    split = tern(["split", coordinator, "right", "--cwd", projectDir, "--json", "--", "node", `${repoDir()}/tui/src/main.ts`, projectDir], "pipe", "pipe");
  } catch (e) {
    console.error(`Tern で coordinator の隣に thread の一覧を開けませんでした: tern を起動できません: ${(e as Error).message}`);
    return null;
  }
  if (split.code !== 0) {
    console.error(`Tern で coordinator の隣に thread の一覧を開けませんでした: ${ternReason(split)}`);
    return null;
  }
  let block: string | null = null;
  try {
    const id = (JSON.parse(split.stdout) as { block?: unknown } | null)?.block;
    if (typeof id === "number") block = String(id);
  } catch {
    // 読めない出力は、下で番号の無い出力と同じ失敗にする
  }
  if (block === null) {
    console.error(`Tern で coordinator の隣に thread の一覧を開けませんでした: tern split の出力にブロックの番号がありません: ${split.stdout.slice(0, 200)}`);
    return null;
  }
  const focused = tern(["focus", coordinator, "--json"], "pipe", "pipe");
  if (focused.code !== 0) console.error(`Tern で coordinator にフォーカスを戻せませんでした: ${ternReason(focused)}`);
  return block;
}

export default {
  HOST_SESSION_LABEL,
  detect,
  hostName,
  hostStopCommand,
  hostFindCommand,
  hostSelf,
  hostGet,
  hostStatus,
  hostScreen,
  sendWaitsForTyping,
  notifiesParent,
  hostKeys,
  hostSend,
  hostWait,
  hostLaunch,
  hostFind,
  hostRunChild,
  hostTerminals,
  hostEvents,
  hostAttach,
  hostHide,
  hostPlace,
  usePlace,
  hostPlaceMissing,
  hostOpenList,
  hostKill,
  hostKillQuietly,
  hostRemoveCaptured,
  // Tern には写しを読む画面が無く、一覧（pj ls --watch）は thread のフォルダの報告の印のファイルの変化で読み直すので、何もしない
  hostShowReport: () => ({ ok: true }),
} satisfies HostDriver;
