// coordinator・thread・見張りのプログラムを動かす terminal の側（host）との境目。
// TS のコマンドは hc を直接呼ばず、ここの host* だけを使う。別の host で動かすときは、この module と同じ形の実装に替える。
// bin/_host.sh は bash の使い手（pj）が使う関数だけを持つ。その関数（hostGet・hostAttach と同じ名前の host_*）を変えるときは
// 両方を直す。
//
// <terminal> は host が付ける番号（hc なら t7）で、project.json の coordinator.terminal と thread.json の terminal に入る。
// 失敗の理由は host のコマンドが stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）
import { type ChildProcess, type ChildProcessByStdio, spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { CHILD_MAX_BUFFER, spawnFailure } from "./child-process.ts";
import { jqRawOrEmpty } from "./jq.ts";

// 起動した thread の terminal に付ける、会話の id の印の名前。hostLaunch が付け、hostFind が探す
export const HOST_SESSION_LABEL = "thread.session";

// host の実装の名前。利用者向けの文と、host に問い合わせられなかったことを記録に残すときの理由に使う（thread-keepalive の
// keepalive-state の waiting-hc と keepalive.log の理由の列。古いコードの見張りと共有する形なので、hc では値を変えない）
export function hostName(): string {
  return "hc";
}

// terminal の中のプログラムを止めるよう利用者に案内するコマンド
export function hostStopCommand(terminal: string): string {
  return `hc kill ${terminal}`;
}

// 会話の id の印（hostLaunch が付ける）で terminal を探すよう利用者に案内するコマンド
export function hostFindCommand(session: string): string {
  return `hc ls --label ${HOST_SESSION_LABEL}=${session}`;
}

// host のコマンドが失敗したときの終了コード。hostGet の 3 は terminal が無いこと
export type HostFailure = { ok: false; code: number };
export type HostDone = { ok: true } | HostFailure;

// 一覧（state.js の rowsOf）が読む terminal の形。status は agent の状態（hostStatus と同じ文字列。分からなければ null）
export type ListTerminal = { address: string; state: string; status: string | null; cwd: string | null };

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

// このスクリプトが動いている terminal の番号。host の terminal の外なら理由を出して null
export function hostSelf(): string | null {
  const self = process.env.HC_TERMINAL_ID ?? "";
  if (self === "") {
    console.error("hc の terminal の中で実行してください（HC_TERMINAL_ID がありません）");
    return null;
  }
  return self;
}

// terminal の様子の JSON の文字列。呼び出し側が読む欄は _host.sh の host_get の説明のとおり（.state・.cwd・.status.state・
// .foreground.argv）。終了コードは、terminal が無ければ 3、読めなければそのほかの 0 でない値
export function hostGet(terminal: string, stderr: "inherit" | "ignore" = "inherit"): { ok: true; json: string } | HostFailure {
  const { code, stdout } = hc(["get", terminal, "--json"], "pipe", stderr);
  return code === 0 ? { ok: true, json: stdout } : { ok: false, code };
}

// agent の状態（hostGet の .status.state）。分からなければ空
export function hostStatus(terminal: string): { ok: true; status: string } | HostFailure {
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

// いま見えている画面の文字
export function hostScreen(terminal: string): { ok: true; screen: string } | HostFailure {
  const { code, stdout } = hc(["read", terminal, "--lines", "0"], "pipe");
  return code === 0 ? { ok: true, screen: stdout } : { ok: false, code };
}

// キーを押す。人が打っている途中なら、少し途切れるのを待ってから押す
export function hostKeys(terminal: string, key: string): HostDone {
  return done(hc(["keys", terminal, key], "ignore").code);
}

// 本文を貼り付けて Enter を押す。人の書きかけがあれば、最後の打鍵から DRAFT_WAIT_SEC 秒（agent/claude-code/draft.ts）まで待つ。
// 許可の確認などで止まっている（blocked）相手には送らずに失敗する。wait を渡すと、送ったターンが終わるのをその秒数まで待つ。
// 本文は包まずにそのまま届ける。送り手の印が要る本文は、呼び出し側が sender-mark.ts の signedBy で包んでから渡す。
// hc send は送り手の HC_TERMINAL_ID があると本文を <hc from> で包むので、hc send の子の環境からだけ外す（hc run で外すと
// hc が親を記録せず、終了・許可待ちの知らせが coordinator に届かなくなる）
export function hostSend(terminal: string, text: string, wait?: number): HostDone {
  const args = wait === undefined ? ["send", terminal, text] : ["send", "--wait", "--timeout", String(wait), terminal, text];
  const { HC_TERMINAL_ID: _, ...env } = process.env;
  return done(hc(args, "ignore", "inherit", env).code);
}

// agent が作業を終えるか止まるまで、<秒> を上限に待つ
export function hostWait(terminal: string, seconds: number): HostDone {
  return done(hc(["wait", terminal, "--timeout", String(seconds)], "ignore").code);
}

// thread の agent を、呼び出し元の terminal が終わっても残る terminal で起動し、番号を返す。会話の id の印を付ける。
// 失敗したら host の出力を返す。失敗を返しても terminal は作られていることがある（hostFind で探せる）
export function hostLaunch(cwd: string, session: string, argv: string[]): { ok: true; address: string } | { ok: false; output: string } {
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

// 裏で動かす補助（見張りなど）を、呼び出し元の terminal と一緒に終わる子として起動する。終わっても呼び出し元に知らせない。
// rm なら、終わった後に terminal を残さない
export function hostRunChild(cwd: string, argv: string[], rm = false): HostDone {
  const options = rm ? ["--bg", "--rm"] : ["--bg"];
  return done(hc(["run", ...options, "--no-notify", "--json", "--cwd", cwd, "--", ...argv], "ignore").code);
}

// 会話の id の印が付いた、動いている terminal の番号
export function hostFind(session: string): { ok: true; addresses: string[] } | HostFailure {
  const { code, stdout } = hc(["ls", "--json", "--label", `${HOST_SESSION_LABEL}=${session}`], "pipe");
  if (code !== 0) return { ok: false, code };
  return { ok: true, addresses: terminalsOf(stdout).map((t) => String(t.address)) };
}

// 動いている terminal の番号と起動した作業フォルダ。host が空の出力を返したときは、「1 つも無い」と読まずに失敗する
export function hostList(): { ok: true; terminals: { address: string; cwd: string }[] } | HostFailure {
  const { code, stdout } = hc(["ls", "--json"], "pipe");
  if (code !== 0) return { ok: false, code };
  // jq -e が空の入力で 4 を返すのと同じ
  if (stdout.trim() === "") return { ok: false, code: 4 };
  return {
    ok: true,
    terminals: terminalsOf(stdout)
      .filter((t) => t.state !== "finished")
      .map((t) => ({ address: String(t.address), cwd: typeof t.cwd === "string" ? t.cwd : "" })),
  };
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

export type TerminalsRead = { ok: true; terminals: ListTerminal[] } | { ok: false; reason: string };

// 渡した terminal のうち動いているものの様子。1 つも動いていなければ []。agent の状態は host の一覧に無いので、動いている
// terminal のうち渡したものだけを 1 つずつ読む（読む回数は、渡した中で動いている terminal の数）。
// 一覧に出てから読むまでに無くなった terminal は出さない。渡した terminal が 1 つも無ければ host に問い合わせない。
// 全体で timeoutMs を過ぎたら、いま動いている host のコマンドをまとまりごと止めて失敗を返す。失敗の理由は host のコマンドが
// stderr に出したもので、うまくいったときの stderr はどこにも出さない。host のコマンドを起動できない・hc get の出力が JSON で
// ないときは、失敗を返さずに投げる（呼び出し側は reject も host から読めなかった失敗として扱う）
export async function hostTerminals(addresses: string[], timeoutMs: number): Promise<TerminalsRead> {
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

// host の terminal 全部の様子を、変わるたびに onChange に渡す。最初の 1 回は起動した時点の全部。終わらずに流し続け、
// host から受けられなくなったら done が終了コードと理由で終わる。状態の変化は host から流れてくるものを受けるので、何も変わらない
// 間は host に問い合わせない。hc events は終わらずに流し続けるものなので、hc が 0 で終わっても失敗（1）にする。
// host のコマンドの stderr は 1 行ずつそのまま stderr に出し、最後の 1 行を理由にする。stop は host のコマンドをまとまりごと止める。
// host のコマンドを起動できなければ、done は終了コードで終わらずに reject する
export function hostEvents(onChange: (terminals: ListTerminal[]) => void): { done: Promise<{ code: number; reason: string }>; stop(): void } {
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

// terminal の画面をこの terminal に出して操作できるようにする。user が離れるまで戻らない
export function hostAttach(terminal: string): HostDone {
  return done(hc(["attach", terminal], "inherit").code);
}

// 中のプログラムを終わらせる。stdout に "ignore" を渡すと hc の出力を捨てる
export function hostKill(terminal: string, stdout: "inherit" | "ignore" = "inherit"): HostDone {
  return done(hc(["kill", terminal], stdout).code);
}

// 終わった terminal を消す
export function hostRemove(terminal: string): HostDone {
  return done(hc(["rm", terminal], "inherit").code);
}

// host のコマンドの stdout と stderr を受け、失敗したときだけ返す（うまくいったときの出力は捨てる）。stdout に流すと、hc kill が
// stdout に書く止めた terminal の JSON が、呼び出し側（cleanup）の出力に混ざるため。出力は $(… 2>&1) と同じく末尾の改行を落とす。
// stdout と stderr は別のパイプで受けるので、stdout の後に stderr を並べる（出た順は保たない）
export type HostCaptured = { ok: true } | { ok: false; code: number; output: string };
function hcCaptured(args: string[], env: NodeJS.ProcessEnv = process.env): HostCaptured {
  const result = spawnSync("hc", args, { stdio: ["inherit", "pipe", "pipe"], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER, env });
  if (result.error) throw result.error;
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  return code === 0 ? { ok: true } : { ok: false, code, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.replace(/\n+$/, "") };
}

// terminal の中のプログラムを終わらせる。止めたのは coordinator として扱い、host が親に知らせを出すなら出させない。
// 失敗したら host の出力を返す。
// hc は呼び出し元を HC_TERMINAL_ID で決め、親が自分で止めた子の終了だけを親に「exited」と知らせないので、この 1 回の hc kill の
// HC_TERMINAL_ID を coordinator にする（process.env は変えない）。coordinator が空（project に記録が無い）なら、このコマンドの
// 環境のまま呼ぶ
export function hostKillQuietly(terminal: string, coordinator: string): HostCaptured {
  return hcCaptured(["kill", terminal], coordinator === "" ? process.env : { ...process.env, HC_TERMINAL_ID: coordinator });
}

// hostRemove と同じく終わった terminal を消し、失敗したら host の出力を返す
export function hostRemoveCaptured(terminal: string): HostCaptured {
  return hcCaptured(["rm", terminal]);
}

// 報告の印（report-mark.ts の setCurrentReport・clearCurrentReport）の写しを、host の画面が読めるように terminal に付ける。
// status と時刻を省くと消す。正本は thread のフォルダのファイルで、報告済みかの判定には写しを使わない。
// 写しを読むのは、thread のフォルダを見ずに terminal だけを並べる画面（herdr-app の sidebar の my-agents の kids.js）と、
// threads/ を読み直すきっかけに時刻の変化を見る一覧（state.js の signatureOf）。読み直した一覧が前の印を読まないよう、
// 印のファイルを変えてから呼ぶ
export function hostShowReport(terminal: string, status = "", at = ""): HostDone {
  return done(hc(["label", terminal, `report=${status}`, `report.at=${at}`], "ignore").code);
}

// hc の実装が呼ぶ Herdr の画面の側のプログラム（<repo>/herdr-mod/src/bin/）の repo。物理のパスで決める。symlink を通したパス
// （core/src への symlink）から呼んでも、このファイルの実体から 3 つ上をたどる
function repoDir(): string {
  return resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "../../..");
}

// coordinator の隣に thread の一覧を開き、開いた pane の番号を返す。開かなかった・開けなかったら理由を stderr に出して null。
// previousPane は前に開いた一覧の pane（無ければ空）で、残っていると 2 枚になるので閉じさせる。
// hc の実装では、一覧を開けるのは Herdr アプリの terminal の中（HERDR_SESSION がある）だけ
export function hostOpenList(projectDir: string, coordinator: string, previousPane: string): string | null {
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

// project の進み具合のタブを開き、終了コードを返す。開く先が無いだけなら理由を stderr に出して 0。name は project の名前。
// hc の実装では、タブを開けるのは Herdr アプリの terminal の中（HERDR_SESSION がある）だけ
export function hostOpenOverview(projectDir: string, name: string): number {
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
