// host の約束（core/src/lib/host.ts の HostDriver）の Tern 版。中核は host/hosts.json の登録からこの module の default を読み込む。
// 各関数の約束は HostDriver の説明のとおりで、ここには Tern での実現の仕方だけを書く。いまは読み取り・起動・停止の操作を持ち、
// 送信（#158）・イベント（#159）などは呼ぶと理由つきで投げる。
// 失敗の理由は tern が stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）。
// 中核の host.ts は型だけを import する（hc 版と同じく、中核が読み込む途中で循環させないため）。
// 中核の部品を実行時に import するのは core/src/lib/host-api.ts だけにする（hc 版と同じ）
import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";
import { CHILD_MAX_BUFFER } from "../../../core/src/lib/host-api.ts";
import type { HostCaptured, HostDone, HostDriver, HostFailure } from "../../../core/src/lib/host.ts";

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

function detect(): boolean {
  return (process.env.TERN_PANE ?? "") !== "";
}

function hostName(): string {
  return "tern";
}

function hostStopCommand(terminal: string): string {
  return `tern close ${terminal}`;
}

// 退避中のブロックはタブ名が読めないので、印ではなく会話の id そのもので探させる（起動のコマンドの文字列に入っている）。
// tern ls --json は整形された複数行の JSON で、grep では止めるのに要るブロックの番号が出ないので、jq で番号だけを出す
function hostFindCommand(session: string): string {
  return `tern ls --json | jq -r '.sessions[] | (.tabs[].blocks[], .parked[]) | select((.command // "") | contains("${session}")) | .id'`;
}

// Tern の CLI は PATH に無いことが多い（/Applications/Tern.app/Contents/MacOS/tern）。Tern の pane の中では TERN_EXE に入っている
function tern(
  args: string[],
  stdout: "pipe" | "ignore" | "inherit",
  stderr: "pipe" | "inherit" | "ignore" = "inherit",
): { code: number; stdout: string; stderr: string } {
  const exe = process.env.TERN_EXE ?? "";
  const result = spawnSync(exe === "" ? "tern" : exe, args, {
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

// 退避中（park）のブロックはタブの blocks から消え、セッションの parked に同じ形で入る。detached は形を確かめていないので読まない
function blocksOf(session: TernSession): TernBlock[] {
  return [...(session.tabs ?? []).flatMap((tab) => tab.blocks ?? []), ...(session.parked ?? [])];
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
  // 0 でない終了コードで終わったブロックは、タブに残って live が true のまま（Tern 1.0.4 の実機で確かめた）
  let state: TerminalView["state"] = block.live === true && block.exited === null ? "live" : "finished";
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
    const reason = parked.stderr.split("\n").filter((line) => line.trim() !== "").at(-1) ?? `終了コード ${parked.code}`;
    console.error(`Tern でタブから外せなかったので、thread はタブのまま置きます: ${reason}`);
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
  hostLaunch,
  hostFind,
  hostRunChild,
  // 呼び出し側は reject を host から読めなかった失敗として扱う
  hostTerminals: async () => notYet("hostTerminals"),
  hostEvents: () => notYet("hostEvents"),
  hostAttach: () => notYet("hostAttach"),
  hostKill,
  hostKillQuietly,
  hostRemoveCaptured,
  hostShowReport: () => notYet("hostShowReport"),
} satisfies HostDriver;
