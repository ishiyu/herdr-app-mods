// host の約束（core/src/lib/host.ts の HostDriver）の Tern 版。中核は host/hosts.json の登録からこの module の default を読み込む。
// 各関数の約束は HostDriver の説明のとおりで、ここには Tern での実現の仕方だけを書く。いまは読み取りの操作と一覧の変化の受け取り
// （hostTerminals・hostEvents）を持ち、起動・停止（#157）・送信（#158）などは呼ぶと理由つきで投げる。
// 失敗の理由は tern が stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）。
// 中核の host.ts は型だけを import する（hc 版と同じく、中核が読み込む途中で循環させないため）。
// 中核の部品を実行時に import するのは core/src/lib/host-api.ts だけにする（hc 版と同じ）。hc 版の関数は import しない（host の実装どうしは独立）
import { type ChildProcess, type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { CHILD_MAX_BUFFER } from "../../../core/src/lib/host-api.ts";
import type { HostDriver, HostFailure, ListTerminal, TerminalsRead } from "../../../core/src/lib/host.ts";

// #157 で、起動した thread のタブ名に thread.session=<会話の id> の印として付ける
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

function detect(): boolean {
  return (process.env.TERN_PANE ?? "") !== "";
}

function hostName(): string {
  return "tern";
}

function hostStopCommand(terminal: string): string {
  return `tern close ${terminal}`;
}

function hostFindCommand(session: string): string {
  return `tern ls --json | grep -F '${HOST_SESSION_LABEL}=${session}'`;
}

// Tern の CLI は PATH に無いことが多い（/Applications/Tern.app/Contents/MacOS/tern）。Tern の pane の中では TERN_EXE に入っている
function ternExe(): string {
  const exe = process.env.TERN_EXE ?? "";
  return exe === "" ? "tern" : exe;
}

function tern(args: string[], stdout: "pipe" | "ignore", stderr: "inherit" | "ignore" = "inherit"): { code: number; stdout: string } {
  const result = spawnSync(ternExe(), args, {
    stdio: ["ignore", stdout, stderr],
    encoding: "utf8",
    maxBuffer: CHILD_MAX_BUFFER,
  });
  if (result.error) throw result.error;
  // bash と同じく、signal で終わったら 128 + 番号
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  return { code, stdout: result.stdout ?? "" };
}

// 待つ間に止められる tern（hostTerminals・hostEvents）は、プロセスのまとまりを分けて起こし、まとまりごと止める。
// tern が起こした子を残さないため
function spawnGroup(args: string[]): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(ternExe(), args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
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

type TernBlock = { id?: unknown; live?: unknown; exited?: unknown; cwd?: unknown };
type TernSession = { tabs?: { blocks?: TernBlock[] }[]; parked?: TernBlock[] };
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

// tern ls --json の sessions の、タブのブロックと退避中（park）のブロック。退避中のブロックはタブの blocks から消え、
// セッションの parked に同じ形で入る。detached は形を確かめていないので読まない
function blocksOf(sessions: unknown[]): TernBlock[] {
  return (sessions as TernSession[]).flatMap((session) => [...(session.tabs ?? []).flatMap((tab) => tab.blocks ?? []), ...(session.parked ?? [])]);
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
  const block = blocksOf(listed.items).find((b) => String(b.id) === terminal);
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

function hostStatus(terminal: string): { ok: true; status: string } | HostFailure {
  const got = viewOf(terminal, "inherit");
  return got.ok ? { ok: true, status: got.view.status?.state ?? "" } : got;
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
      terminals: blocksOf(sessions.items)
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
      const changed = read.listing(blocksOf(sessions.items));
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

function notYet(name: string): never {
  throw new Error(`Tern の host では ${name} をまだ作っていません（#15 の子の issue で足します）`);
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
  hostKeys: () => notYet("hostKeys"),
  hostSend: () => notYet("hostSend"),
  hostWait,
  hostLaunch: () => notYet("hostLaunch"),
  hostFind: () => notYet("hostFind"),
  hostRunChild: () => notYet("hostRunChild"),
  hostTerminals,
  hostEvents,
  hostAttach: () => notYet("hostAttach"),
  hostKill: () => notYet("hostKill"),
  hostKillQuietly: () => notYet("hostKillQuietly"),
  hostRemoveCaptured: () => notYet("hostRemoveCaptured"),
  // Tern には写しを読む画面が無く、一覧（pj ls --watch）は thread のフォルダの報告の印のファイルの変化で読み直すので、何もしない
  hostShowReport: () => ({ ok: true }),
} satisfies HostDriver;
