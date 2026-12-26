// host の約束（core/src/lib/host.ts の HostDriver）の hc 版。中核は host/hosts.json の登録からこの module の default を読み込む。
// 各関数の約束は HostDriver の説明のとおりで、ここには hc での実現の仕方だけを書く。
// 失敗の理由は hc が stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）。
// 中核の host.ts は型だけを import する。実行時に import すると、中核の host.ts がこの module を読み込む途中で循環する。
// 中核の部品を実行時に import するのは core/src/lib/host-api.ts だけにする（中核の部品のファイルが動いても黙って壊れないように）
import { type ChildProcess, type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { CHILD_MAX_BUFFER, jqRawOrEmpty, spawnFailure } from "../../../core/src/lib/host-api.ts";
import type { HostCaptured, HostDone, HostDriver, HostFailure, ListTerminal, TerminalsRead } from "../../../core/src/lib/host.ts";

const HOST_SESSION_LABEL = "thread.session";

// thread-keepalive の keepalive-state の waiting-hc と keepalive.log の理由の列にも入る。古いコードの見張りと共有する形なので、
// 値を変えない
function hostName(): string {
  return "hc";
}

function hostStopCommand(terminal: string): string {
  return `hc kill ${terminal}`;
}

function hostFindCommand(session: string): string {
  return `hc ls --label ${HOST_SESSION_LABEL}=${session}`;
}

type Stream = "pipe" | "ignore" | "inherit";

// bash の関数と同じく、stdin は呼び出し元のものを渡す（hostAttach は user の打鍵を読む）
function hc(
  args: string[],
  stdout: Stream,
  stderr: Exclude<Stream, "pipe"> = "inherit",
  env: NodeJS.ProcessEnv = process.env,
): { code: number; stdout: string } {
  const result = spawnSync("hc", args, { stdio: ["inherit", stdout, stderr], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER, env });
  if (result.error) throw result.error;
  // bash と同じく、signal で終わったら 128 + 番号
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  return { code, stdout: result.stdout ?? "" };
}

function done(code: number): HostDone {
  return code === 0 ? { ok: true } : { ok: false, code };
}

function detect(): boolean {
  return (process.env.HC_TERMINAL_ID ?? "") !== "";
}

function hostSelf(): string | null {
  const self = process.env.HC_TERMINAL_ID ?? "";
  if (self === "") {
    console.error("hc の terminal の中で実行してください（HC_TERMINAL_ID がありません）");
    return null;
  }
  return self;
}

// hc get は terminal が無ければ 3 で終わる
function hostGet(terminal: string, stderr: "inherit" | "ignore" = "inherit"): { ok: true; json: string } | HostFailure {
  const { code, stdout } = hc(["get", terminal, "--json"], "pipe", stderr);
  return code === 0 ? { ok: true, json: stdout } : { ok: false, code };
}

function hostStatus(terminal: string): { ok: true; status: string } | HostFailure {
  const got = hostGet(terminal);
  if (!got.ok) return got;
  let parsed: { status?: { state?: unknown } | null } | null;
  try {
    parsed = JSON.parse(got.json);
  } catch {
    // 読めない出力は hc から読めなかったのと同じ失敗にする（終了コードは jq が読めない入力で返す 2 にそろえる）
    console.error(`hc get の出力を JSON として読めません: ${got.json.slice(0, 200)}`);
    return { ok: false, code: 2 };
  }
  return { ok: true, status: jqRawOrEmpty(parsed?.status?.state) };
}

function hostScreen(terminal: string): { ok: true; screen: string } | HostFailure {
  const { code, stdout } = hc(["read", terminal, "--lines", "0"], "pipe");
  return code === 0 ? { ok: true, screen: stdout } : { ok: false, code };
}

// hc send は人の書きかけがあると最後の打鍵から hc の draft_wait まで待ち、hc keys は人が 3 秒ほど打たなければ押す
const sendWaitsForTyping = true;

// hc は thread（hc run で起こした子）の終了と許可待ちを、起動元の terminal（coordinator）に自分で知らせる（thread は --no-notify なしで起動する）
const notifiesParent = true;

function hostKeys(terminal: string, key: string): HostDone {
  return done(hc(["keys", terminal, key], "ignore").code);
}

// hc send は送り手の HC_TERMINAL_ID があると本文を <hc from> で包むので、hc send の子の環境からだけ外す（process.env は変えない。
// hc run で外すと hc が親を記録せず、終了・許可待ちの知らせが coordinator に届かなくなる）
function hostSend(terminal: string, text: string, wait?: number): HostDone {
  const args = wait === undefined ? ["send", terminal, text] : ["send", "--wait", "--timeout", String(wait), terminal, text];
  const { HC_TERMINAL_ID: _, ...env } = process.env;
  return done(hc(args, "ignore", "inherit", env).code);
}

function hostWait(terminal: string, seconds: number): HostDone {
  return done(hc(["wait", terminal, "--timeout", String(seconds)], "ignore").code);
}

function hostLaunch(cwd: string, session: string, argv: string[]): { ok: true; address: string } | { ok: false; output: string } {
  const { code, stdout } = hc(
    ["run", "--bg", "--json", "--outlive-parent", "--cwd", cwd, "--label", `${HOST_SESSION_LABEL}=${session}`, "--", ...argv],
    "pipe",
  );
  if (code === 0) {
    // jq -er '.address' と同じく、null・false でなければ番号として使う
    const address = jqRawOrEmpty(parseObject(stdout)?.address);
    if (address !== "") return { ok: true, address };
  }
  return { ok: false, output: stdout.replace(/\n+$/, "") };
}

function hostRunChild(cwd: string, argv: string[], rm = false): HostDone {
  const options = rm ? ["--bg", "--rm"] : ["--bg"];
  return done(hc(["run", ...options, "--no-notify", "--json", "--cwd", cwd, "--", ...argv], "ignore").code);
}

function hostFind(session: string): { ok: true; addresses: string[] } | HostFailure {
  const { code, stdout } = hc(["ls", "--json", "--label", `${HOST_SESSION_LABEL}=${session}`], "pipe");
  if (code !== 0) return { ok: false, code };
  return { ok: true, addresses: terminalsOf(stdout).map((t) => String(t.address)) };
}

// 待つ間に止められる host のコマンド（hostTerminals・hostEvents）は、プロセスのまとまりを分けて起こし、まとまりごと止める。
// host のコマンドが起こした子（hc が固まって待っているものなど）を残さないため
function spawnGroup(args: string[]): ChildProcessByStdio<null, Readable, Readable> {
  return spawn("hc", args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
}

function stopGroup(child: ChildProcess): void {
  // pid が無いのは起動できなかったとき。止めるプロセスが無い
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}

// host のコマンドを起こして stdout・stderr・終了コードを受ける。signal で止められたら、まとまりごと止めて終わりを待たずに null
function hcAsync(args: string[], signal: AbortSignal): Promise<{ code: number; stdout: string; stderr: string } | null> {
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

// agent の状態は hc ls の一覧に無いので、動いている terminal のうち渡したものだけを hc get で 1 つずつ読む
// （読む回数は、渡した中で動いている terminal の数）。hc get の出力が JSON でないときは、失敗を返さずに投げる
async function hostTerminals(addresses: string[], timeoutMs: number): Promise<TerminalsRead> {
  if (addresses.length === 0) return { ok: true, terminals: [] };
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  try {
    return (await readTerminals(addresses, timeout.signal)) ?? { ok: false, reason: `${timeoutMs / 1000} 秒待っても応答がありませんでした` };
  } finally {
    clearTimeout(timer);
  }
}

// 止められたら null
async function readTerminals(addresses: string[], signal: AbortSignal): Promise<TerminalsRead | null> {
  const failed = (r: { code: number; stderr: string }) => ({ ok: false as const, reason: r.stderr.trim() || `終了コード ${r.code}` });
  const listed = await hcAsync(["ls", "--json"], signal);
  if (listed === null) return null;
  if (listed.code !== 0) return failed(listed);
  const wanted = new Set(addresses);
  const terminals: ListTerminal[] = [];
  for (const t of terminalsOf(listed.stdout)) {
    const address = String(t.address);
    if (!wanted.has(address)) continue;
    const got = await hcAsync(["get", address, "--json"], signal);
    if (got === null) return null;
    if (got.code === 0) terminals.push(listTerminal(JSON.parse(got.stdout) as HcTerminal));
    else if (got.code !== 3) return failed(got);
  }
  return { ok: true, terminals };
}

// hc events は終わらずに流し続けるものなので、hc が 0 で終わっても失敗（1）にする
function hostEvents(onChange: (terminals: ListTerminal[]) => void): { done: Promise<{ code: number; reason: string }>; stop(): void } {
  const child = spawnGroup(["events", "--json"]);
  const read = hcEventsReader();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const changed = read(line);
    if (changed !== null) onChange(changed);
  });
  let reason = "";
  createInterface({ input: child.stderr }).on("line", (line) => {
    reason = line;
    process.stderr.write(`${line}\n`);
  });
  const done = new Promise<{ code: number; reason: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code === null || code === 0 ? 1 : code, reason }));
  });
  return { done, stop: () => stopGroup(child) };
}

function hostAttach(terminal: string): HostDone {
  return done(hc(["attach", terminal], "inherit").code);
}

function hostKill(terminal: string, stdout: "inherit" | "ignore" = "inherit"): HostDone {
  return done(hc(["kill", terminal], stdout).code);
}

// stdout に流すと、hc kill が stdout に書く止めた terminal の JSON が、呼び出し側（cleanup）の出力に混ざる。
// stdout と stderr は別のパイプで受けるので、stdout の後に stderr を並べる（出た順は保たない）
function hcCaptured(args: string[], env: NodeJS.ProcessEnv = process.env): HostCaptured {
  const result = spawnSync("hc", args, { stdio: ["inherit", "pipe", "pipe"], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER, env });
  if (result.error) throw result.error;
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  return code === 0 ? { ok: true } : { ok: false, code, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.replace(/\n+$/, "") };
}

// hc は呼び出し元を HC_TERMINAL_ID で決め、親が自分で止めた子の終了だけを親に「exited」と知らせないので、この 1 回の hc kill の
// HC_TERMINAL_ID を coordinator にする（process.env は変えない）。coordinator が空（project に記録が無い）なら、このコマンドの
// 環境のまま呼ぶ
function hostKillQuietly(terminal: string, coordinator: string): HostCaptured {
  return hcCaptured(["kill", terminal], coordinator === "" ? process.env : { ...process.env, HC_TERMINAL_ID: coordinator });
}

function hostRemoveCaptured(terminal: string): HostCaptured {
  return hcCaptured(["rm", terminal]);
}

// 写しは hc の terminal の label（report・report.at）。herdr-app の sidebar の my-agents の kids.js が読む
function hostShowReport(terminal: string, status = "", at = ""): HostDone {
  return done(hc(["label", terminal, `report=${status}`, `report.at=${at}`], "ignore").code);
}

// 一覧と進み具合のタブを開く Herdr アプリの画面の側のプログラム（<repo>/herdr-mod/src/bin/）の repo。物理のパスで決める。
// symlink を通したパス（core/src への symlink）から呼んでも、このファイルの実体から 3 つ上をたどる
function repoDir(): string {
  return resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "../../..");
}

// 一覧を開けるのは Herdr アプリの terminal の中（HERDR_SESSION がある）だけ
function hostOpenList(projectDir: string, coordinator: string, previousPane: string): string | null {
  if ((process.env.HERDR_SESSION ?? "") === "") {
    console.error("Herdr アプリの terminal の外なので、thread の一覧は開きません");
    return null;
  }
  const opened = spawnSync(join(repoDir(), "herdr-mod/src/bin/open-list"), [projectDir, coordinator, previousPane], {
    stdio: ["inherit", "pipe", "inherit"],
    encoding: "utf8",
  });
  if (opened.error !== undefined) {
    console.error(`thread の一覧の pane を開く open-list を起動できません: ${spawnFailure(opened)}`);
    return null;
  }
  // 開けなかった理由は open-list が stderr に出す
  return opened.status === 0 ? opened.stdout.replace(/\n+$/, "") : null;
}

// タブを開けるのは Herdr アプリの terminal の中（HERDR_SESSION がある）だけ
function hostOpenOverview(projectDir: string, name: string): number {
  if (!process.env.HERDR_SESSION) {
    console.error(`Herdr アプリの terminal の外なので、進み具合のタブは開きません（取り直した結果は ${projectDir}/umbrella/status.json）`);
    return 0;
  }
  // coordinator が Bash ツールから呼ぶだけで、前面のプロセスに意味は無いので、exec の代わりに子として起こす
  const opened = spawnSync(join(repoDir(), "herdr-mod/src/bin/open-overview"), [projectDir, name], { stdio: "inherit" });
  if (opened.error) {
    console.error(`open-overview を起動できません: ${opened.error.message}`);
    return 1;
  }
  // シグナルで終わったら status は null
  return opened.status ?? 1;
}

// --- hc に固有の読み替え（hc の JSON の形を知るのはここだけ）

type HcTerminal = { address?: unknown; state?: unknown; status?: unknown; cwd?: unknown };

function parseObject(text: string): Record<string, unknown> | null {
  const value: unknown = JSON.parse(text);
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// hc ls --json の terminals
function terminalsOf(listed: string): HcTerminal[] {
  const terminals = parseObject(listed)?.terminals;
  if (!Array.isArray(terminals)) throw new Error(`hc ls の出力に terminals の配列がありません: ${listed.slice(0, 200)}`);
  return terminals as HcTerminal[];
}

// hc の terminal 1 件を、一覧が使う値だけにする。hc の status は { app, state, msg } の object で、state.js は文字列（state）を
// 比べるので、ここで state だけにする
export function listTerminal(t: HcTerminal): ListTerminal {
  const status = t.status as { state?: unknown } | string | null | undefined;
  return {
    address: t.address as string,
    state: t.state as string,
    status: typeof status === "string" ? status : ((status?.state as string | undefined) ?? null),
    cwd: (t.cwd as string | undefined) ?? null,
  };
}

// 表（Map<address, terminal>）に `hc events --json` の 1 行を当てた新しい表を返す。
// 1 行目は全 terminal の写し（{ terminals: [...] }）、その後は差分（{ method: "event", params: { type, terminal, data } }）、
// 15 秒ごとの heartbeat、取りこぼしたら missed と新しい写しが来る。
// 返り値の changed は、表が変わりうる行だったか（heartbeat や一覧に出さない種類の差分なら false）
export function applyHcMessage(table: Map<string, ListTerminal>, msg: unknown): { table: Map<string, ListTerminal>; changed: boolean } {
  const m = msg as { terminals?: unknown; method?: unknown; params?: { terminals?: unknown; type?: unknown; terminal?: unknown; data?: unknown } } | null;
  const snapshot = Array.isArray(m?.terminals) ? m.terminals : Array.isArray(m?.params?.terminals) ? m.params.terminals : null;
  if (snapshot !== null) {
    return { table: new Map((snapshot as HcTerminal[]).map((t) => [t.address as string, listTerminal(t)])), changed: true };
  }
  if (m?.method !== "event" || !m.params) return { table, changed: false };
  const { type, terminal: address } = m.params as { type?: unknown; terminal: string };
  const data = (m.params.data ?? {}) as HcTerminal;
  if (type === "created") {
    const next = new Map(table);
    next.set(address, listTerminal({ ...data, address }));
    return { table: next, changed: true };
  }
  const current = table.get(address);
  if (!current) return { table, changed: false };
  let updated: ListTerminal;
  if (type === "removed") {
    const next = new Map(table);
    next.delete(address);
    return { table: next, changed: true };
  } else if (type === "finished") {
    updated = { ...current, state: "finished", status: null };
  } else if (type === "lost") {
    updated = { ...current, state: "lost" };
  } else if (type === "restarted") {
    updated = { ...current, state: "live" };
  } else if (type === "status") {
    updated = { ...current, status: listTerminal({ status: data.status ?? null }).status };
  } else {
    // turn・title・size・keep・foreground・doc・labels は一覧に出さない
    return { table, changed: false };
  }
  const next = new Map(table);
  next.set(address, updated);
  return { table: next, changed: true };
}

// `hc events --json` の行を順に受け、host の terminal 全部の一覧（hostTerminals と同じ形）が前に返したものと変わったときだけ、
// 一覧を返す。heartbeat では返さない。JSON として読めない行は理由を stderr に出して飛ばす。
// hostEvents が使う
export function hcEventsReader(): (line: string) => ListTerminal[] | null {
  let table = new Map<string, ListTerminal>();
  let last: string | null = null;
  return (line) => {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      console.error(`hc events の行を JSON として読めません: ${line.slice(0, 200)}`);
      return null;
    }
    const applied = applyHcMessage(table, msg);
    if (!applied.changed) return null;
    table = applied.table;
    const terminals = [...table.values()];
    const out = JSON.stringify(terminals);
    if (out === last) return null;
    last = out;
    return terminals;
  };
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
  hostKill,
  hostKillQuietly,
  hostRemoveCaptured,
  hostShowReport,
  hostOpenList,
  hostOpenOverview,
} satisfies HostDriver;
