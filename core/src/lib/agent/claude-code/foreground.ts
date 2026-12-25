// terminal の前面で claude が動いているかの見分け方。送る前に相手を確かめる理由は isClaudeWith の説明に書く
import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { hostGet } from "../../host.ts";

// terminal の前面で、prompt ファイルを渡された claude が動いているか。
//   running     動いている
//   stopped     動いていない（terminal がもう無い not_found を含む）
//   unreadable  hc から読めなかった。「動いていない」と同じに扱うと、message が動いている claude の横に同じ会話をもう 1 本起こす
export type ClaudeWith = "running" | "stopped" | "unreadable";

// hostGet の JSON が、前面で <prompt> を渡された claude が動いている terminal か。
// state が live、foreground.argv[0] の最後の名前が claude、かつ argv の要素のうち最後の名前が prompt の
// ファイル名と同じもの（改行を含む要素は除く。thread の最初のメッセージが最後の要素に入る）の中に、prompt のパスと同じ文字列か、
// フォルダの実体のパスが prompt のフォルダの実体のパスと同じものがあること。実体で比べるのは、置き場への symlink を
// 通したパスで起動した claude も動いているとみなすため。prompt のファイル自体は symlink にしないので、
// フォルダまでたどる
export function claudeWithIn(terminal: unknown, prompt: string): boolean {
  if (typeof terminal !== "object" || terminal === null) return false;
  const t = terminal as { state?: unknown; foreground?: { argv?: unknown } | null };
  const argv = t.foreground?.argv;
  if (t.state !== "live" || !Array.isArray(argv) || typeof argv[0] !== "string" || lastName(argv[0]) !== "claude") return false;
  const name = lastName(prompt);
  const candidates = argv.filter((a): a is string => typeof a === "string" && lastName(a) === name && !a.includes("\n"));
  if (candidates.includes(prompt)) return true;
  let promptDir: string | null | undefined;
  for (const candidate of candidates) {
    // prompt のフォルダの実体は、比べる候補が出たときに 1 回だけ作る
    if (promptDir === undefined) promptDir = realDirOf(prompt);
    if (promptDir === null) return false;
    const dir = realDirOf(candidate);
    if (dir !== null && dir === promptDir) return true;
  }
  return false;
}

// hostGet の JSON が、前面で会話の id <session> を渡された claude が動いている terminal か。state が live、
// foreground.argv[0] の最後の名前が claude、かつ argv に会話の id があること。会話の id の印は claude が終わってシェルが残った
// terminal にも残るので、前面の argv で見分ける
export function claudeWithSessionIn(terminal: unknown, session: string): boolean {
  const t = terminal as { state?: unknown; foreground?: { argv?: unknown } | null } | null;
  const argv = Array.isArray(t?.foreground?.argv) ? (t.foreground.argv as unknown[]) : [];
  const first = typeof argv[0] === "string" ? argv[0] : "";
  return t?.state === "live" && lastName(first) === "claude" && argv.includes(session);
}

// bash の ${path##*/} と同じく、最後の / の後ろ
function lastName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

// パスのフォルダの実体のパス（cd -P <フォルダ> && pwd -P と同じ）。フォルダが無い・読めない・
// フォルダでないときと、相対パス（claude の作業フォルダが分からないので、どこから見たフォルダか決まらない）では作れないので null
function realDirOf(path: string): string | null {
  if (!path.startsWith("/")) return null;
  try {
    const real = realpathSync(dirname(path));
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

// hostSend は相手がシェルだと本文をコマンドとして実行させてしまうので、送る前に必ず確かめる。
// terminal が無い（再起動で消えた）のは普通に起きる状態なので、「動いていない」に数える
export function isClaudeWith(terminal: string, prompt: string): ClaudeWith {
  // hc の stderr は捨てる（動いていない terminal の not_found を出さない）
  const got = hostGet(terminal, "ignore");
  if (!got.ok) return got.code === 3 ? "stopped" : "unreadable";
  let parsed: unknown;
  try {
    parsed = JSON.parse(got.json);
  } catch {
    // 読めない JSON は前面で claude が動いている terminal とはみなさない
    return "stopped";
  }
  return claudeWithIn(parsed, prompt) ? "running" : "stopped";
}
