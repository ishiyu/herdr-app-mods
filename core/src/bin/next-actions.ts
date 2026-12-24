// project の umbrella の配下で次に取れるアクションを、plugin devflow の skill /next-actions で 1 回集める。coordinator が
// 作業の区切りと user に聞かれたときに呼ぶ。project を置いた checkout で claude -p を非対話で動かし、
// 報告の全文を <project>/next-actions.md に書いて、AFK と HITL の行を stdout に返す。GitHub と追跡されているファイルは
// 書き換えない（走査が台帳の写し .local/devflow/ を更新するだけ）。
// 失敗したとき（走査が ERROR= で止まったとき・走査が回らなかったときを含む）は前の next-actions.md を残す。
// 入口は拡張子の無い next-actions（open が書く許可の規則 Bash(<bin>/next-actions *) がパスを名前で指すため）で、import されたら動く。
//
// usage: next-actions <project のフォルダ>
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { resolve } from "node:path";
import { otelResourceAttributes } from "../lib/otel.ts";

// 1 回の実行の打ち切り（秒）。local-projects の実測で 1〜2 分
const TIMEOUT = 600;
// 費用を抑えるため Haiku で回す。分類は devflow の走査のスクリプトが決め、モデルはそれを報告の形に並べるだけなので足りる
const MODEL = "haiku";
const DEVFLOW_ID = "devflow@agent-plugins";

const SCHEMA = `{
  "type": "object",
  "properties": {
    "actions": {
      "type": "array",
      "description": "報告の AFK と HITL の欄に出した行。1 行 1 件。人がやる は H ごとに 1 件に分ける",
      "items": {
        "type": "object",
        "properties": {
          "mode": {"type": "string", "enum": ["AFK", "HITL"]},
          "action": {"type": "string", "description": "行頭のアクション名（エピックの作成 / 深掘り / 機能の起票 / Slice の起票 / 調査 / 書き戻し / 実装 / PR を見る / 閉じる / 人がやる）"},
          "issue": {"type": "integer", "description": "対象の issue 番号"},
          "humanTask": {"type": "string", "description": "人がやる の行は H の番号（例: H1）。ほかの行は空文字"},
          "title": {"type": "string", "description": "対象の題名。人がやる は H の題名"},
          "reason": {"type": "string", "description": "行の理由と診断（1〜2 文）"},
          "command": {"type": "string", "description": "添えるコマンド（例: /devflow:dig-slice 123）。無ければ空文字"}
        },
        "required": ["mode", "action", "issue", "humanTask", "title", "reason", "command"]
      }
    },
    "report": {"type": "string", "description": "/next-actions の報告の全文（Markdown）"}
  },
  "required": ["actions", "report"]
}`;

type Action = {
  mode: "AFK" | "HITL";
  action: string;
  issue: number;
  humanTask: string;
  title: string;
  reason: string;
  command: string;
};
type StructuredOutput = { actions: Action[]; report: string };

function usage(): never {
  // 前の bash の版の $0 と同じく、呼ばれた入口のパスを出す
  console.error(`usage: ${process.argv[1]} <project のフォルダ>`);
  process.exit(1);
}

function reject(message: string): never {
  console.error(message);
  process.exit(1);
}

// 前の bash の版の [[ -f ]] と同じく、無い・途中がフォルダでないものはファイルでないとみなす
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 前の bash の版の ${s:0:n} と同じく、先頭の n 文字（UTF-16 の単位でなく文字で数える）
function head(text: string, n: number): string {
  return [...text].slice(0, n).join("");
}

// project.json の umbrella を、前の版の jq -r '.umbrella // empty' と同じ文字にする
function umbrellaOf(projectDir: string): string {
  const config: unknown = JSON.parse(readFileSync(`${projectDir}/project.json`, "utf8"));
  if (!isObject(config)) throw new Error(`${projectDir}/project.json が JSON のオブジェクトではありません`);
  const umbrella = config.umbrella;
  if (umbrella === undefined || umbrella === null || umbrella === false) return "";
  return typeof umbrella === "string" ? umbrella : JSON.stringify(umbrella);
}

// plugin devflow の走査のスクリプトの場所を、claude plugin list --json の出力から選ぶ。
// 登録は版の違うものが並ぶのがふつう。Claude Code は repo の settings.local.json で有効にした plugin について、
// 下のフォルダで会話を起動するたびに、そのフォルダを projectPath にした local の登録をそのときの版で足し、
// plugin list は cwd に関係なく全部を返す。Claude Code 2.1.328 の実測では、読み込まれるのは起動したフォルダに
// 当てはまる登録（scope が user か、projectPath がそのフォルダかその親）のうち配列で先に来るものなので、
// claude -p を起動する repoRoot について同じ規則で選ぶ（docs に記述が無く、版で変わりうる）。
// 返すのは選んだ installPath（無ければ空）と devflow@agent-plugins の登録の数。形が違えば投げる
function pickDevflow(output: string, repoRoot: string): { installPath: string; registered: number } {
  const list: unknown = JSON.parse(output);
  if (!Array.isArray(list)) throw new Error("配列でない");
  const all = list.filter((entry: unknown) => {
    // 前の版の jq の .id と同じく、null は読み飛ばし、オブジェクトでない要素は読めないとする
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

// claude -p の結果の structured_output が決めた形か
function isStructuredOutput(value: unknown): value is StructuredOutput {
  return (
    isObject(value) &&
    typeof value.report === "string" &&
    Array.isArray(value.actions) &&
    value.actions.every(
      (a) =>
        isObject(a) &&
        (a.mode === "AFK" || a.mode === "HITL") &&
        typeof a.issue === "number" &&
        Number.isInteger(a.issue) &&
        [a.action, a.humanTask, a.title, a.reason, a.command].every((v) => typeof v === "string"),
    )
  );
}

// jq の round（0.5 を 0 から遠い側へ）。Math.round は負の数で 0 に近い側へ丸める
function jqRound(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

function actionLine(a: Action): string {
  return (
    `- ${a.action} #${a.issue}${a.humanTask === "" ? "" : ` ${a.humanTask}`} ${a.title} — ${a.reason}` +
    (a.command === "" ? "" : ` → ${a.command}`)
  );
}

function section(actions: Action[], mode: Action["mode"], label: string): string {
  const lines = actions.filter((a) => a.mode === mode).map(actionLine);
  return lines.length === 0 ? `${label}: なし` : `${label}:\n${lines.join("\n")}`;
}

// claude -p を起動して、stdout と終了コードを返す。timeoutSec を過ぎたら claude を止めて timedOut を返す。
// spawnSync でなく非同期で待つのは、待つ間もシグナルの処理（実行中の印を消す）を動かすため
function runClaude(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutSec: number,
): Promise<{ timedOut: true } | { timedOut: false; code: number; stdout: string }> {
  return new Promise((done, fail) => {
    const child = spawn("claude", args, { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    // 待ち続ける handle を残さないよう、終わったら timer を外す
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      done({ timedOut: true });
    }, timeoutSec * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // シグナルで止まったときは、前の版（bash）と同じく 128 + シグナルの番号を終了コードにする
      const status = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
      done({ timedOut: false, code: status, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

async function main(args: string[]): Promise<void> {
  if (args.length !== 1 || !isFile(`${args[0]}/project.json`)) usage();
  const projectDir = resolve(args[0]);
  // project は open が <repo>/.local/<置き場>/<name> に作る（置き場は _lib.sh の data_dir_of）
  const repoRoot = resolve(projectDir, "../../..");
  const report = `${projectDir}/next-actions.md`;
  const lock = `${projectDir}/next-actions.lock`;

  const umbrella = umbrellaOf(projectDir);
  if (umbrella === "") reject("umbrella が登録されていません（bin/umbrella で登録します）");
  const umbrellaMatch = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#([0-9]+)$/.exec(umbrella);
  if (umbrellaMatch === null) {
    reject(`project.json の umbrella（${umbrella}）を読めません（owner/repo#番号 の形で書きます）`);
  }
  const number = umbrellaMatch[1];

  // plugin devflow（ishiyu/agent-plugins の devflow@agent-plugins）の走査のスクリプトの場所は、入れた版で変わるので
  // claude plugin list --json の installPath で引く（1 秒弱。claude -p の 1〜3 分に比べて小さい）。
  // 実行中の印を取る前なので、待つ間にシグナルで止まっても消すものは無い
  const listed = spawnSync("claude", ["plugin", "list", "--json"], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
  if (listed.error !== undefined || listed.status !== 0) {
    reject("claude plugin list --json が失敗しました（plugin devflow の場所を引けません）");
  }
  let devflow: { installPath: string; registered: number };
  try {
    devflow = pickDevflow(listed.stdout, repoRoot);
  } catch (e) {
    reject(`claude plugin list --json の devflow@agent-plugins を読めません: ${head((e as Error).message, 300)}`);
  }
  const devflowRoot = devflow.installPath;
  if (devflowRoot === "") {
    if (devflow.registered === 0) {
      reject("plugin devflow（devflow@agent-plugins）が入っていません（claude plugin install devflow@agent-plugins で入れます）");
    }
    reject(
      `plugin devflow（devflow@agent-plugins）は入っていますが、${repoRoot} で読み込まれる登録（scope が user か、この repo を含むフォルダの local の登録）がありません（claude plugin install devflow@agent-plugins で user に入れます）`,
    );
  }
  const scan = `${devflowRoot}/scripts/scan.sh`;
  if (!isFile(scan)) reject(`devflow@agent-plugins の走査のスクリプト（${scan}）がありません`);
  // plugin devflow は既定で無効なので、project を置いた repo の設定に頼らずここで有効にする。
  // テレメトリの属性は、この実行の費用を coordinator・thread の会話と分けて引けるように付ける
  const settings = JSON.stringify({
    enabledPlugins: { [DEVFLOW_ID]: true },
    env: { OTEL_RESOURCE_ATTRIBUTES: otelResourceAttributes(projectDir, "local_projects.role=next-actions") },
  });

  // 同時に 2 つは回さない。打ち切りの時間を過ぎて残った印は、途中で止まった実行の残りとみなして消す
  // （前の版の find -mmin +11 と同じく、変更から 11 分を過ぎたもの）
  try {
    const stat = statSync(lock);
    if (stat.isDirectory() && Date.now() - stat.mtimeMs > (TIMEOUT / 60 + 1) * 60 * 1000) rmdirSync(lock);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  try {
    mkdirSync(lock);
  } catch {
    // 前の版（mkdir … 2>/dev/null）と同じく、取れない理由を問わず実行中として断る
    reject(`ほかの next-actions が実行中です（${lock}）。終わってから回してください`);
  }
  // 走査の成否は、走査のスクリプトが環境変数 DEVFLOW_SCAN_RESULT のファイルに書く（model を通らない）。
  // claude -p は走査が止まっても成功し、model は判定を出さずに報告を返すので、model の出力では成否を見分けない
  let scanResult: string | undefined;
  // 終わるとき（成功・失敗・シグナル）に印と成否のファイルを消す。process.exit も exit を通る
  process.on("exit", () => {
    try {
      rmdirSync(lock);
    } catch (e) {
      console.error(`next-actions: ${(e as Error).message}`);
    }
    if (scanResult !== undefined) rmSync(scanResult, { force: true });
  });
  // シグナルで止められたら、前の版（bash の trap … EXIT）と同じく後始末をして 128 + シグナルの番号で終わる。子の claude は止めない
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => process.exit(128 + constants.signals[signal]));
  }
  // 前の版の mktemp と同じく、TMPDIR に本人だけが読み書きできる空のファイルを作る
  scanResult = `${tmpdir()}/tmp.${randomBytes(8).toString("hex")}`;
  writeFileSync(scanResult, "", { flag: "wx", mode: 0o600 });

  // user の CLAUDE.md や hook がセッションの始めに振り返りなどを求めても、この実行ではしない
  const instruction = `このセッションは local projects の bin/next-actions が非対話で起動した、${umbrella} についての読み取り専用の実行です。
セッション開始のプロトコル（/retrospective・session-goal）は行いません。/next-actions の手順どおりに判定し、GitHub と repo の追跡されているファイルは書き換えません。走査が台帳の写し（.local/devflow/）を更新するのは構いません。
scan.sh は \`bash ${scan} <番号>\` の形で、cd・パイプ・リダイレクトを付けず、環境変数を前に置かずに 1 コマンドで実行してください。
最後に、AFK と HITL の欄に出した行を actions に 1 行ずつ入れ、/next-actions の報告の全文を report に入れて返してください。`;

  // 読み取りに要るツールだけを許し、ほかは聞かずに断る（dontAsk）。MCP は読まない（数百のツールの説明で context が膨らむ）。
  // セッションを残さない（振り返りの対象にしない）。
  // gh は許さない。判定の材料（issue の本文・PR の状態）は走査が GitHub で確かめて写しに置き、skill はそれを Read で読む。
  // 走査は skill の frontmatter の allowed-tools と同じく bash <絶対パス> の形で許す。許可では版のフォルダ（installPath の
  // 最後の段）を * にする。上の版の選び方が Claude Code の版で変わり、model が skill の ${CLAUDE_PLUGIN_ROOT}（実際に
  // 読み込まれた版）で scan.sh を組んでも、許可に当たるようにするため。末尾は :* でなく「空白と *」にする
  // （Claude Code 2.1.328 の実測で、:* の形では途中の * が当たらなかった）
  // DEVFLOW_SCAN_RESULT は claude -p の起動の環境に置く（走査まで届く）。model がコマンドの前に置くと許可の形に当たらない。
  // PWD も作業フォルダにそろえる（前の版は cd してから起動していた）
  const versionsDir = devflowRoot.slice(0, devflowRoot.lastIndexOf("/"));
  const ran = await runClaude(
    [
      "-p",
      `/next-actions ${number}`,
      "--model",
      MODEL,
      "--output-format",
      "json",
      "--json-schema",
      SCHEMA,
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
    repoRoot,
    { ...process.env, DEVFLOW_SCAN_RESULT: scanResult, PWD: repoRoot },
    TIMEOUT,
  );

  if (ran.timedOut) reject(`claude -p が ${TIMEOUT / 60} 分で終わらないので打ち切りました`);
  // 前の版の $(…) と同じく、末尾の改行を落として扱う
  const output = ran.stdout.replace(/\n+$/, "");
  let result: unknown;
  try {
    result = JSON.parse(output);
  } catch {
    result = undefined;
  }
  if (!isObject(result)) reject(`claude -p が失敗しました（exit ${ran.code}）: ${head(output, 200)}`);
  if (ran.code !== 0 || result.is_error === true) {
    const subtype = result.subtype;
    const reason = subtype === undefined || subtype === null || subtype === false ? `exit ${ran.code}` : String(subtype);
    const message = typeof result.result === "string" ? head(result.result, 200) : "";
    reject(`claude -p が失敗しました（${reason}）: ${message}`);
  }
  // 走査が止まっても、model が走査を呼ばなくても（許可で断られたときを含む）、skill は報告を返して claude -p は成功する。
  // actions が空でも「やることが無い」とは限らないので、走査が書いた成否で見分ける
  const [scanStatus = "", scanError = ""] = readFileSync(scanResult, "utf8").split("\n");
  switch (scanStatus) {
    case "RESULT=ok":
      break;
    case "RESULT=error":
      reject(`走査（scan.sh）が止まりました: ${head(scanError, 300)}`);
    case "":
      reject("走査（scan.sh）が回りませんでした（model が走査を呼ばなかったか、許可で断られた）");
    default:
      reject(`走査（scan.sh）の成否を読めません: ${head(scanStatus, 200)}`);
  }
  const structured = result.structured_output;
  if (!isStructuredOutput(structured)) reject("claude -p の結果が決めた形（actions と report）になっていません");

  // 時刻は UTC の秒まで（前の版の date -u '+%Y-%m-%d %H:%M:%S UTC' と同じ形）
  const iso = new Date().toISOString();
  const at = `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
  const cost = result.total_cost_usd;
  // 費用は前の版の jq の .total_cost_usd * 1000 | round / 1000 と同じ値と書き方
  const costText = typeof cost === "number" ? `（$${jqRound(cost * 1000) / 1000}）` : "";
  writeFileSync(
    report,
    `# /next-actions ${umbrella}\n\n${at} に bin/next-actions が ${MODEL} で実行${costText}。\n\n${structured.report}\n`,
  );

  console.log(section(structured.actions, "AFK", "AFK（投げれば回る）"));
  console.log(section(structured.actions, "HITL", "HITL（人が座る）"));
  console.log(`全文: ${report}`);
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(`next-actions: ${(e as Error).message}`);
  process.exit(1);
});
