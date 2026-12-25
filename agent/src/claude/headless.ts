// 画面なしで 1 回動かす操作（約束の summaryHeadless・nextActionsHeadless）の Claude Code の実装。どちらも claude -p を 1 回起こす。
// 起こす経路・並び・打ち切りの秒数・指示と schema の文は中核（bin/cleanup・bin/next-actions）が持ち、ここは claude -p の引数と
// 結果の読み方だけを持つ
import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import type { HeadlessFailure, NextActionsDone, NextActionsRequest, SummaryDone, SummaryRequest } from "../../../core/src/lib/agent/agent.ts";
import { CHILD_MAX_BUFFER, isBlank, isFileOrThrow, jqRaw, spawnFailure } from "../../../core/src/lib/agent-api.ts";
import { spawnWithTimeout } from "./spawn-with-timeout.ts";

// 費用を抑えるため Haiku で回す。要約は写しを節に並べ直すだけ、次の一手は分類を devflow の走査のスクリプトが決め、
// モデルはそれを報告の形に並べるだけなので足りる
const MODEL = "haiku";
// 要約 1 本の費用の上限（ドル）。数十 KB の写しなら $0.01〜0.05 の見込みで、大きすぎる写しを渡したときの歯止め
const SUMMARY_BUDGET = "0.3";
// 要約の打ち切りは perl の alarm（終了コード 142）で行う。JS の timer は、bin/cleanup が判定の git・gh を spawnSync で待つ間は
// 動かず、打ち切りが遅れるため
const ALARM_SCRIPT = 'alarm shift; exec @ARGV or die "exec: $!\\n"';
const TIMED_OUT = 128 + constants.signals.SIGALRM;
const DEVFLOW_ID = "devflow@agent-plugins";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const jqTruthy = (value: unknown): boolean => value !== undefined && value !== null && value !== false;

// 先頭の n 文字（UTF-16 の単位でなく文字で数え、サロゲートのペアを割らない）
function headChars(text: string, n: number): string {
  return [...text].slice(0, n).join("");
}

// claude の stdin と stdout は <scratch>.in・<scratch>.out のファイルにつなぐ（bin/cleanup の判定の spawnSync でイベントループが
// 止まっている間も、大きな入出力でパイプが詰まらないように）
async function runSummary(o: SummaryRequest): Promise<SummaryDone | HeadlessFailure> {
  const inputPath = `${o.scratch}.in`;
  const outputPath = `${o.scratch}.out`;
  writeFileSync(inputPath, `${o.input}\n`);
  const inputFd = openSync(inputPath, "r");
  const outputFd = openSync(outputPath, "w");
  const started = Date.now();
  let child: ReturnType<typeof spawn>;
  try {
    // ツールを持たせず、user の設定（hook など）と MCP とスキルを読まない。system prompt を差し替えるので、入力はほぼ写しだけになる
    child = spawn(
      "perl",
      [
        "-e",
        ALARM_SCRIPT,
        String(o.timeoutSec),
        "claude",
        "-p",
        "--model",
        MODEL,
        "--output-format",
        "json",
        "--system-prompt",
        o.systemPrompt,
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--max-budget-usd",
        SUMMARY_BUDGET,
      ],
      { cwd: o.cwd, stdio: [inputFd, outputFd, "inherit"] },
    );
  } finally {
    closeSync(inputFd);
    closeSync(outputFd);
  }
  const ran = await new Promise<number>((resolveRan, rejectRan) => {
    child.on("error", rejectRan);
    child.on("close", (code, signal) => resolveRan(code ?? 128 + (signal === null ? 0 : constants.signals[signal])));
  });
  // 終わった時刻は、claude が出力のファイルに最後に書いた時刻で取る。close を受けるのは、bin/cleanup の後の thread の判定の
  // spawnSync が終わってからなので、受けた時刻で測ると、その判定の時間まで足される
  const elapsedSec = Math.max(0, Math.floor((statSync(outputPath).mtimeMs - started) / 1000));
  if (ran === TIMED_OUT) return { ok: false, reason: `${o.timeoutSec} 秒で打ち切った` };
  const output = readFileSync(outputPath, "utf8").replace(/\n+$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    parsed = null;
  }
  if (!isObject(parsed)) return { ok: false, reason: `claude -p が exit ${ran}: ${headChars(output, 200)}` };
  if (ran !== 0 || parsed.is_error === true) {
    const subtype = jqTruthy(parsed.subtype) ? jqRaw(parsed.subtype) : `exit ${ran}`;
    const reason = headChars(jqTruthy(parsed.result) ? jqRaw(parsed.result) : "", 200).replace(/\n+$/, "");
    return { ok: false, reason: `claude -p が ${subtype.replace(/\n+$/, "")}: ${reason}` };
  }
  const text = typeof parsed.result === "string" ? parsed.result.replace(/\n+$/, "") : "";
  if (isBlank(text)) return { ok: false, reason: "claude -p の出力が空" };
  return { ok: true, text, elapsedSec, costUsd: typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : null };
}

// plugin devflow の走査のスクリプトの場所を、claude plugin list --json の出力から選ぶ。
// 登録は版の違うものが並ぶのがふつう。Claude Code は repo の settings.local.json で有効にした plugin について、
// 下のフォルダで会話を起動するたびに、そのフォルダを projectPath にした local の登録をそのときの版で足し、
// plugin list は cwd に関係なく全部を返す。Claude Code 2.1.328 の実測では、読み込まれるのは起動したフォルダに
// 当てはまる登録（scope が user か、projectPath がそのフォルダかその親）のうち配列で先に来るものなので、
// claude -p を起動する repoRoot について同じ規則で選ぶ（docs に記述が無く、版で変わりうる）。
// 返すのは選んだ installPath（無ければ空）と devflow@agent-plugins の登録の数。形が違えば投げる
export function pickDevflow(output: string, repoRoot: string): { installPath: string; registered: number } {
  const list: unknown = JSON.parse(output);
  if (!Array.isArray(list)) throw new Error("配列でない");
  const all = list.filter((entry: unknown) => {
    // jq の .id と同じく、null は読み飛ばし、オブジェクトでない要素は読めないとする
    if (entry === null) return false;
    if (!isObject(entry)) throw new Error("登録がオブジェクトでない");
    return entry.id === DEVFLOW_ID;
  }) as Record<string, unknown>[];
  const loaded = all.filter((entry) => {
    const path = entry.projectPath;
    return entry.scope === "user" || (typeof path === "string" && (repoRoot === path || repoRoot.startsWith(`${path}/`)));
  });
  const installPath = loaded.length === 0 ? "" : loaded[0].installPath;
  if (typeof installPath !== "string" || (installPath !== "" && !installPath.startsWith("/"))) {
    throw new Error("installPath が絶対パスでない");
  }
  return { installPath, registered: all.length };
}

async function runNextActions(o: NextActionsRequest): Promise<NextActionsDone | HeadlessFailure> {
  const repoRoot = o.checkout;
  // plugin devflow（ishiyu/agent-plugins の devflow@agent-plugins）の走査のスクリプトの場所は、入れた版で変わるので
  // claude plugin list --json の installPath で引く（1 秒弱。claude -p の 1〜3 分に比べて小さい）
  const listed = spawnSync("claude", ["plugin", "list", "--json"], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    maxBuffer: CHILD_MAX_BUFFER,
  });
  const listFailure = spawnFailure(listed);
  if (listFailure !== null) {
    return { ok: false, reason: `claude plugin list --json が失敗しました（plugin devflow の場所を引けません）: ${listFailure}` };
  }
  let devflow: { installPath: string; registered: number };
  try {
    devflow = pickDevflow(listed.stdout, repoRoot);
  } catch (e) {
    return { ok: false, reason: `claude plugin list --json の devflow@agent-plugins を読めません: ${headChars((e as Error).message, 300)}` };
  }
  const devflowRoot = devflow.installPath;
  if (devflowRoot === "") {
    if (devflow.registered === 0) {
      return { ok: false, reason: "plugin devflow（devflow@agent-plugins）が入っていません（claude plugin install devflow@agent-plugins で入れます）" };
    }
    return {
      ok: false,
      reason: `plugin devflow（devflow@agent-plugins）は入っていますが、${repoRoot} で読み込まれる登録（scope が user か、この repo を含むフォルダの local の登録）がありません（claude plugin install devflow@agent-plugins で user に入れます）`,
    };
  }
  const scan = `${devflowRoot}/scripts/scan.sh`;
  if (!isFileOrThrow(scan)) return { ok: false, reason: `devflow@agent-plugins の走査のスクリプト（${scan}）がありません` };
  // plugin devflow は既定で無効なので、project を置いた repo の設定に頼らずここで有効にする。
  // テレメトリの属性は、この実行の費用を coordinator・thread の会話と分けて引けるように付ける
  const settings = JSON.stringify({ enabledPlugins: { [DEVFLOW_ID]: true }, env: { OTEL_RESOURCE_ATTRIBUTES: o.otelAttributes } });

  // 走査の成否は、走査のスクリプトが環境変数 DEVFLOW_SCAN_RESULT のファイルに書く（model を通らない）。
  // claude -p は走査が止まっても成功し、model は判定を出さずに報告を返すので、model の出力では成否を見分けない。
  // 本人だけが読み書きできる空のファイルを作る。消すのは scratch を作った呼び出し側
  const scanResult = `${o.scratch}.scan-result`;
  writeFileSync(scanResult, "", { flag: "wx", mode: 0o600 });

  // 走査の打ち方は下の許可の形に合わせる。指示の 2 行目の後ろに差し込む
  const lines = o.instruction.split("\n");
  lines.splice(2, 0, `scan.sh は \`bash ${scan} <番号>\` の形で、cd・パイプ・リダイレクトを付けず、環境変数を前に置かずに 1 コマンドで実行してください。`);
  const instruction = lines.join("\n");

  // 読み取りに要るツールだけを許し、ほかは聞かずに断る（dontAsk）。MCP は読まない（数百のツールの説明で context が膨らむ）。
  // セッションを残さない（振り返りの対象にしない）。
  // gh は許さない。判定の材料（issue の本文・PR の状態）は走査が GitHub で確かめて写しに置き、skill はそれを Read で読む。
  // 走査は skill の frontmatter の allowed-tools と同じく bash <絶対パス> の形で許す。許可では版のフォルダ（installPath の
  // 最後の段）を * にする。上の版の選び方が Claude Code の版で変わり、model が skill の ${CLAUDE_PLUGIN_ROOT}（実際に
  // 読み込まれた版）で scan.sh を組んでも、許可に当たるようにするため。末尾は :* でなく「空白と *」にする
  // （Claude Code 2.1.328 の実測で、:* の形では途中の * が当たらなかった）
  // DEVFLOW_SCAN_RESULT は claude -p の起動の環境に置く（走査まで届く）。model がコマンドの前に置くと許可の形に当たらない。
  // PWD も作業フォルダにそろえる（cd してから起動したときと同じ環境にする）。子の claude は呼び出し側がシグナルで止められても止めない
  const versionsDir = devflowRoot.slice(0, devflowRoot.lastIndexOf("/"));
  const ran = await spawnWithTimeout(
    "claude",
    [
      "-p",
      `/next-actions ${o.issue}`,
      "--model",
      MODEL,
      "--output-format",
      "json",
      "--json-schema",
      o.schema,
      "--append-system-prompt",
      instruction,
      "--no-session-persistence",
      "--strict-mcp-config",
      "--settings",
      settings,
      "--exclude-dynamic-system-prompt-sections",
      "--permission-mode",
      "dontAsk",
      "--tools",
      "Bash",
      "Read",
      "Grep",
      "Glob",
      "Skill",
      "--allowedTools",
      `Bash(bash ${versionsDir}/*/scripts/scan.sh *)`,
      "Read",
      "Grep",
      "Glob",
      "Skill",
    ],
    { cwd: repoRoot, env: { ...process.env, DEVFLOW_SCAN_RESULT: scanResult, PWD: repoRoot }, timeoutSec: o.timeoutSec },
  );

  if (ran.timedOut) return { ok: false, reason: `claude -p が ${o.timeoutSec / 60} 分で終わらないので打ち切りました` };
  // 末尾の改行を落として扱う
  const output = ran.stdout.replace(/\n+$/, "");
  let result: unknown;
  try {
    result = JSON.parse(output);
  } catch {
    result = undefined;
  }
  if (!isObject(result)) return { ok: false, reason: `claude -p が失敗しました（exit ${ran.code}）: ${headChars(output, 200)}` };
  if (ran.code !== 0 || result.is_error === true) {
    const subtype = result.subtype;
    const reason = subtype === undefined || subtype === null || subtype === false ? `exit ${ran.code}` : String(subtype);
    const message = typeof result.result === "string" ? headChars(result.result, 200) : "";
    return { ok: false, reason: `claude -p が失敗しました（${reason}）: ${message}` };
  }
  // 走査が止まっても、model が走査を呼ばなくても（許可で断られたときを含む）、skill は報告を返して claude -p は成功する。
  // actions が空でも「やることが無い」とは限らないので、走査が書いた成否で見分ける
  const [scanStatus = "", scanError = ""] = readFileSync(scanResult, "utf8").split("\n");
  switch (scanStatus) {
    case "RESULT=ok":
      break;
    case "RESULT=error":
      return { ok: false, reason: `走査（scan.sh）が止まりました: ${headChars(scanError, 300)}` };
    case "":
      return { ok: false, reason: "走査（scan.sh）が回りませんでした（model が走査を呼ばなかったか、許可で断られた）" };
    default:
      return { ok: false, reason: `走査（scan.sh）の成否を読めません: ${headChars(scanStatus, 200)}` };
  }
  const cost = result.total_cost_usd;
  return { ok: true, structured: result.structured_output, costUsd: typeof cost === "number" ? cost : null };
}

export const summaryHeadless = { model: MODEL, run: runSummary };
export const nextActionsHeadless = { model: MODEL, run: runNextActions };
