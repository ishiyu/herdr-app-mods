// host の約束（core/src/lib/host.ts の HostDriver）の Tern 版。中核は host/hosts.json の登録からこの module の default を読み込む。
// 各関数の約束は HostDriver の説明のとおりで、ここには Tern での実現の仕方だけを書く。いまは読み取りと送信の操作だけを持ち、
// 起動・停止（#157）・イベント（#159）などは呼ぶと理由つきで投げる。
// 失敗の理由は tern が stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）。
// 中核の host.ts は型だけを import する（hc 版と同じく、中核が読み込む途中で循環させないため）。
// 中核の部品を実行時に import するのは core/src/lib/host-api.ts だけにする（hc 版と同じ）
import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import { CHILD_MAX_BUFFER } from "../../../core/src/lib/host-api.ts";
import type { HostDone, HostDriver, HostFailure } from "../../../core/src/lib/host.ts";

// #157 で、起動した thread のタブ名に thread.session=<会話の id> の印として付ける
const HOST_SESSION_LABEL = "thread.session";

// Tern の agents の state から、中核の使い手（state.js・watch.ts・message.ts など）が比べる agent の状態への読み替え。
// exited はここに入れず、terminal が終わった（state が finished）として扱う
const STATUS_OF_AGENT = new Map<unknown, string>([
  ["working", "working"],
  ["waiting_input", "blocked"],
  ["idle", "idle"],
]);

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
function tern(args: string[], stdout: "pipe" | "ignore", stderr: "inherit" | "ignore" = "inherit"): { code: number; stdout: string } {
  const exe = process.env.TERN_EXE ?? "";
  const result = spawnSync(exe === "" ? "tern" : exe, args, {
    stdio: ["ignore", stdout, stderr],
    encoding: "utf8",
    maxBuffer: CHILD_MAX_BUFFER,
  });
  if (result.error) throw result.error;
  // bash と同じく、signal で終わったら 128 + 番号
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  return { code, stdout: result.stdout ?? "" };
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

type TernBlock = { id?: unknown; live?: unknown; cwd?: unknown };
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
// Tern 1.0.4 の実機で確かめた）。読めない・形が違う出力は、hc 版の hostStatus と同じく理由を出して
// 終了コード 2（jq が読めない入力で返す値）の失敗にする。stderr が ignore なら理由も出さない
function ternArray(args: string[], field: string | null, stderr: "inherit" | "ignore"): { ok: true; items: unknown[] } | HostFailure {
  const { code, stdout } = tern(args, "pipe", stderr);
  if (code !== 0) return { ok: false, code };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    if (stderr === "inherit") console.error(`tern ${args.join(" ")} の出力を JSON として読めません: ${stdout.slice(0, 200)}`);
    return { ok: false, code: 2 };
  }
  const items = field === null ? parsed : typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)[field] : undefined;
  if (!Array.isArray(items)) {
    const what = field === null ? "が配列ではありません" : `に ${field} の配列がありません`;
    if (stderr === "inherit") console.error(`tern ${args.join(" ")} の出力${what}: ${stdout.slice(0, 200)}`);
    return { ok: false, code: 2 };
  }
  return { ok: true, items };
}

// ls・agents・process を順に読んで、ブロックの様子にする。process は動いているブロックでだけ読む（終わったブロックに前面は無い）
function viewOf(terminal: string, stderr: "inherit" | "ignore"): { ok: true; view: TerminalView } | HostFailure {
  const listed = ternArray(["ls", "--json"], "sessions", stderr);
  if (!listed.ok) return listed;
  // 退避中（park）のブロックはタブの blocks から消え、セッションの parked に同じ形で入る。detached は形を確かめていないので読まない
  const block = (listed.items as TernSession[])
    .flatMap((session) => [...(session.tabs ?? []).flatMap((tab) => tab.blocks ?? []), ...(session.parked ?? [])])
    .find((b) => String(b.id) === terminal);
  if (block === undefined) {
    if (stderr === "inherit") console.error(`Tern に ${terminal} のブロックがありません`);
    return { ok: false, code: 3 };
  }
  let state: TerminalView["state"] = block.live === true ? "live" : "finished";
  const cwd = typeof block.cwd === "string" ? block.cwd : null;

  // 出るのは引数で起動したブロックの agent だけで、シェルの中で起動した Claude Code（pj open の coordinator）は出ない
  const agents = ternArray(["agents", "--json"], null, stderr);
  if (!agents.ok) return agents;
  const agent = (agents.items as TernAgent[]).find((a) => String(a.pane) === terminal);
  let status: TerminalView["status"] = null;
  const agentStatus = STATUS_OF_AGENT.get(agent?.state);
  if (agent?.state === "exited") state = "finished";
  else if (agentStatus !== undefined) status = { state: agentStatus };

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
  return { ok: true, view: { address: terminal, state, cwd, status, foreground } };
}

function hostGet(terminal: string, stderr: "inherit" | "ignore" = "inherit"): { ok: true; json: string } | HostFailure {
  const got = viewOf(terminal, stderr);
  return got.ok ? { ok: true, json: JSON.stringify(got.view) } : got;
}

// tern events の購読の時点の行の束には終わりの印が無いので、そのブロックの行がこの時間までに来なければ読みやめる
const EVENTS_STATUS_LIMIT_MS = 2000;

// tern events --filter status_changed を購読し、そのブロックの行が来たらその state（JSON の文字列）を stdout に出して購読を止める。
// 来なければ EVENTS_STATUS_LIMIT_MS で何も出さずに止める。hostStatus は同期の関数なので、spawnSync の timeout で読みやめると
// 毎回上限まで待つ。行が来た時点で止めるために、この小さな子を spawnSync で起こす。
// 引数: <tern の実行ファイル> <ブロック> <上限のミリ秒>
const STATUS_FROM_EVENTS = `
const [exe, pane, limitMs] = process.argv.slice(-3);
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const child = spawn(exe, ["events", "--filter", "status_changed"], { stdio: ["ignore", "pipe", "inherit"] });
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
  if (event !== null && typeof event === "object" && String(event.pane) === pane) finish(0, event.state ?? null);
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
  const result = spawnSync(process.execPath, ["-e", STATUS_FROM_EVENTS, exe === "" ? "tern" : exe, terminal, String(EVENTS_STATUS_LIMIT_MS)], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  const code = result.status ?? 128 + (constants.signals[result.signal as NodeJS.Signals] ?? 0);
  if (code !== 0) return { ok: false, code };
  return { ok: true, status: result.stdout === "" ? "" : (STATUS_OF_AGENT.get(JSON.parse(result.stdout)) ?? "") };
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
  sendWaitsForTyping,
  hostKeys,
  hostSend,
  hostWait,
  hostLaunch: () => notYet("hostLaunch"),
  hostFind: () => notYet("hostFind"),
  hostRunChild: () => notYet("hostRunChild"),
  // 呼び出し側は reject を host から読めなかった失敗として扱う
  hostTerminals: async () => notYet("hostTerminals"),
  hostEvents: () => notYet("hostEvents"),
  hostAttach: () => notYet("hostAttach"),
  hostKill: () => notYet("hostKill"),
  hostKillQuietly: () => notYet("hostKillQuietly"),
  hostRemoveCaptured: () => notYet("hostRemoveCaptured"),
  hostShowReport: () => notYet("hostShowReport"),
} satisfies HostDriver;
