// project の umbrella の配下で次に取れるアクションを、plugin devflow の skill /next-actions で 1 回集める。coordinator が
// 作業の区切りと user に聞かれたときに呼ぶ。project の coordinator の agent の「次の一手を 1 回回す」操作で、project を置いた
// checkout で非対話で動かし（Claude Code では claude -p。agent/src/claude/headless.ts）、
// 報告の全文を <project>/next-actions.md に書いて、AFK と HITL の行を stdout に返す。GitHub と追跡されているファイルは
// 書き換えない（走査が台帳の写し .local/devflow/ を更新するだけ）。
// 失敗したとき（走査が ERROR= で止まったとき・走査が回らなかったときを含む）は前の next-actions.md を残す。
// 入口は拡張子の無い next-actions（open が書く許可の規則 Bash(<bin>/next-actions *) がパスを名前で指すため）で、import されたら動く。
//
// usage: next-actions <project のフォルダ>
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { headlessAgentOf, nextActionsModelOf, runNextActionsHeadless } from "../lib/agent/agent.ts";
import { reject, usage } from "../lib/cli.ts";
import { otelResourceAttributes } from "../lib/otel.ts";
import { isFileOrThrow } from "../lib/project-config.ts";

// 1 回の実行の打ち切り（秒）。local-projects の実測で 1〜2 分
const TIMEOUT = 600;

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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// project.json の umbrella を、jq -r '.umbrella // empty' と同じ文字にする
function umbrellaOf(projectDir: string): string {
  const config: unknown = JSON.parse(readFileSync(`${projectDir}/project.json`, "utf8"));
  if (!isObject(config)) throw new Error(`${projectDir}/project.json が JSON のオブジェクトではありません`);
  const umbrella = config.umbrella;
  if (umbrella === undefined || umbrella === null || umbrella === false) return "";
  return typeof umbrella === "string" ? umbrella : JSON.stringify(umbrella);
}

// 次の一手の結果が決めた形か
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

async function main(args: string[]): Promise<void> {
  if (args.length !== 1 || !isFileOrThrow(`${args[0]}/project.json`)) usage(["<project のフォルダ>"]);
  const projectDir = resolve(args[0]);
  const agent = headlessAgentOf(projectDir);
  const model = nextActionsModelOf(agent);
  if (model === null) reject(`この agent（${agent.name}）では next-actions を使えません`);
  // project は open が <repo>/.local/local-projects/<name> に作る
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

  // 同時に 2 つは回さない。打ち切りの時間を過ぎて残った印は、途中で止まった実行の残りとみなして消す
  // （変更から、打ち切りの時間に 1 分を足した 11 分を過ぎたもの）
  try {
    const stat = statSync(lock);
    if (stat.isDirectory() && Date.now() - stat.mtimeMs > (TIMEOUT / 60 + 1) * 60 * 1000) rmdirSync(lock);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  try {
    mkdirSync(lock);
  } catch {
    // 取れない理由を問わず実行中として断る
    reject(`ほかの next-actions が実行中です（${lock}）。終わってから回してください`);
  }
  // agent の実装が一時のファイル（Claude Code では走査の成否のファイル）を置くフォルダ
  let scratchDir: string | undefined;
  // 終わるとき（成功・失敗・シグナル）に印と一時フォルダを消す。process.exit も exit を通る
  process.on("exit", () => {
    try {
      rmdirSync(lock);
    } catch (e) {
      console.error(`next-actions: ${(e as Error).message}`);
    }
    if (scratchDir !== undefined) rmSync(scratchDir, { recursive: true, force: true });
  });
  // シグナルで止められたら、後始末をしてシェルと同じく 128 + シグナルの番号で終わる。agent の子のプロセスは止めない
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => process.exit(128 + constants.signals[signal]));
  }
  scratchDir = mkdtempSync(join(tmpdir(), "tmp."));

  // user の CLAUDE.md や hook がセッションの始めに振り返りなどを求めても、この実行ではしない。
  // 走査（scan.sh）の打ち方は agent の許可の形によるので、agent の実装が 2 行目の後ろに足す
  const instruction = `このセッションは local projects の bin/next-actions が非対話で起動した、${umbrella} についての読み取り専用の実行です。
セッション開始のプロトコル（/retrospective・session-goal）は行いません。/next-actions の手順どおりに判定し、GitHub と repo の追跡されているファイルは書き換えません。走査が台帳の写し（.local/devflow/）を更新するのは構いません。
最後に、AFK と HITL の欄に出した行を actions に 1 行ずつ入れ、/next-actions の報告の全文を report に入れて返してください。`;

  // テレメトリの属性は、この実行の費用を coordinator・thread の会話と分けて引けるように付ける
  const ran = await runNextActionsHeadless(agent, {
    checkout: repoRoot,
    issue: number,
    instruction,
    schema: SCHEMA,
    timeoutSec: TIMEOUT,
    otelAttributes: otelResourceAttributes(projectDir, "local_projects.role=next-actions"),
    scratch: join(scratchDir, "run"),
  });
  if (!ran.ok) reject(ran.reason);
  const structured = ran.structured;
  if (!isStructuredOutput(structured)) reject("次の一手の結果が決めた形（actions と report）になっていません");

  // 時刻は UTC の秒までの YYYY-MM-DD HH:MM:SS UTC
  const iso = new Date().toISOString();
  const at = `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
  // 費用は jq の .total_cost_usd * 1000 | round / 1000 と同じ値と書き方
  const costText = ran.costUsd === null ? "" : `（$${jqRound(ran.costUsd * 1000) / 1000}）`;
  writeFileSync(report, `# /next-actions ${umbrella}\n\n${at} に bin/next-actions が ${model} で実行${costText}。\n\n${structured.report}\n`);

  console.log(section(structured.actions, "AFK", "AFK（投げれば回る）"));
  console.log(section(structured.actions, "HITL", "HITL（人が座る）"));
  console.log(`全文: ${report}`);
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(`next-actions: ${(e as Error).message}`);
  process.exit(1);
});
