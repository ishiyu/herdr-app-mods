// 起動の時点で同じ project で動いている thread を、brief の末尾に添える節。並行する thread が同じファイルを触って取り込みで
// 衝突するのと、テストの全件を重ねて流すのを、起動した thread が前もって判断できるようにする。start が使う
import { readFileSync } from "node:fs";
import { claudeWithIn } from "./claude-terminal.ts";
import { compareCodePoints, isReachableFile, visibleNames } from "./find-projects.ts";
import { hostGet } from "./host.ts";
import { jqField, jqRawOrEmpty } from "./jq.ts";
import { currentReportOf } from "./report-mark.ts";

// 動いているとみなすのは、引き継いでおらず（supersededBy なし）、terminal の前面で thread の claude が動いていて（claudeWithIn）、
// done を報告した後に止まっていない（報告の印が done でない。一覧が「報告済み」に入れ、cleanup が「done の後に追加の依頼」を見るのと
// 同じ印）thread。needs-you・waiting で止まっている thread は、続きで同じ worktree を触るので含める。
// hc から状態を読めなかった thread は、動いていないと決めつけずにそう添える。<除く id> は自分と引き継ぎ元。無ければ空
export function concurrentThreadsSection(project: string, excluded: string[]): string {
  let lines = "";
  for (const id of visibleNames(`${project}/threads`).filter((name) => name.startsWith("t")).sort(compareCodePoints)) {
    const dir = `${project}/threads/${id}`;
    if (!isReachableFile(`${dir}/thread.json`) || excluded.includes(id)) continue;
    const meta: unknown = JSON.parse(readFileSync(`${dir}/thread.json`, "utf8"));
    const terminal = jqRawOrEmpty(jqField(meta, "terminal"));
    if (jqRawOrEmpty(jqField(meta, "supersededBy")) !== "" || terminal === "") continue;
    // terminal が無い（not_found）thread は動いていない。hc の stderr は捨てる
    const got = hostGet(terminal, "ignore");
    if (!got.ok && got.code === 3) continue;
    const paths = isReachableFile(`${dir}/worktrees.txt`)
      ? readFileSync(`${dir}/worktrees.txt`, "utf8")
          .split("\n")
          .filter((path) => path !== "")
          .join("、")
      : "";
    const line = `- ${id}「${jqRawOrEmpty(jqField(meta, "title"))}」: ${paths || "worktree の記録なし"}`;
    if (!got.ok) {
      lines += `${line}（hc から状態を読めず、動いているかは分からない）\n`;
    } else if (runningIn(got.json, `${dir}/system-prompt.md`) && !currentReportOf(dir).startsWith("done ")) {
      lines += `${line}\n`;
    }
  }
  if (lines === "") return "";
  return (
    `\n## 起動の時点で同じ project で動いている thread\n\n${lines}\n` +
    "これらと同じファイルを触るなら report.md に書き、後から取り込まれる側として main へ載せ直す前提で進める。テストの全件など重い処理は、これらの thread と重ねて流さない。\n"
  );
}

function runningIn(json: string, prompt: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    // 読めない JSON は、前面で claude が動いている terminal とはみなさない（claude-terminal.ts の isClaudeWith と同じ）
    return false;
  }
  return claudeWithIn(parsed, prompt);
}
