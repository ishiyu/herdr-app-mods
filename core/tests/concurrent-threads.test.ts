// 起動の時点で動いている thread の節（src/lib/concurrent-threads.ts）。偽の hc を PATH の先頭に置く（host.test.ts と同じ形）。
// start を通して brief の末尾に添えることは tests/run.sh の test_start_appends_running_threads_to_brief
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concurrentThreadsSection } from "../src/lib/concurrent-threads.ts";

// 偽の hc。hc get <terminal> は $FAKE_HC/get-<terminal>.json を出す。無ければ not_found を出して 3、$FAKE_HC/get-error があれば 1 で終わる
const FAKE_HC = `#!/bin/bash
if [[ "$1" == get ]]; then
  if [[ -f "$FAKE_HC/get-error" ]]; then echo "connection refused" >&2; exit 1; fi
  if [[ -f "$FAKE_HC/get-$2.json" ]]; then cat "$FAKE_HC/get-$2.json"; exit 0; fi
  echo '{"error":{"kind":"not_found"}}'
  exit 3
fi
exit 2
`;

const saved = { PATH: process.env.PATH, FAKE_HC: process.env.FAKE_HC };
let fake = "";
let project = "";

beforeEach(() => {
  const t = mkdtempSync(join(tmpdir(), "concurrent-threads-"));
  fake = join(t, "fake");
  mkdirSync(fake);
  writeFileSync(join(fake, "hc"), FAKE_HC);
  chmodSync(join(fake, "hc"), 0o755);
  process.env.PATH = `${fake}:${saved.PATH}`;
  process.env.FAKE_HC = fake;
  project = join(t, "demo");
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// thread のフォルダを作り、terminal の前面でその thread の claude が動いている形にする（live でなければ動いていない形）
function thread(id: string, meta: Record<string, unknown>, live = true): string {
  const dir = join(project, "threads", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "thread.json"), JSON.stringify({ id, ...meta }));
  if (typeof meta.terminal === "string") {
    const argv = live ? ["claude", "--append-system-prompt-file", join(dir, "system-prompt.md")] : ["zsh"];
    writeFileSync(join(fake, `get-${meta.terminal}.json`), JSON.stringify({ address: meta.terminal, state: "live", foreground: { argv } }));
  }
  return dir;
}

const TAIL =
  "これらと同じファイルを触るなら report.md に書き、後から取り込まれる側として main へ載せ直す前提で進める。テストの全件など重い処理は、これらの thread と重ねて流さない。\n";

test("動いている thread を、worktree の記録と並べて書く。done で止まった・引き継いだ・claude が終わった・terminal が無い thread は書かない", () => {
  const t001 = thread("t001", { title: "README の修正", terminal: "t900" });
  writeFileSync(join(t001, "worktrees.txt"), "/w/repo=tmp-a\n\n/w/repo=tmp-b");
  const t002 = thread("t002", { title: "済んだ", terminal: "t901" });
  writeFileSync(join(t002, "report-current"), "done 2026-01-01T00:00:00Z\n");
  thread("t003", { title: "引き継いだ", terminal: "t902", supersededBy: "t009" });
  const t004 = thread("t004", { title: "案を選んでほしい", terminal: "t903" });
  writeFileSync(join(t004, "report-current"), "needs-you 2026-01-01T00:00:00Z\n");
  thread("t005", { title: "終わった", terminal: "t904" }, false);
  thread("t006", { title: "terminal が無い", terminal: "t999" });
  rmSync(join(fake, "get-t999.json"));
  // terminal の無い thread（質問だけの行）
  thread("t007", { title: "質問", kind: "question" });
  // 題名はそのまま書く（\・タブを書き換えない）
  thread("t008", { title: "a\\b\tc", terminal: "t905" });
  // 除く id（自分と引き継ぎ元）
  thread("t010", { title: "自分", terminal: "t906" });
  assert.equal(
    concurrentThreadsSection(project, ["t010", "t011"]),
    "\n## 起動の時点で同じ project で動いている thread\n\n" +
      "- t001「README の修正」: /w/repo=tmp-a、/w/repo=tmp-b\n" +
      "- t004「案を選んでほしい」: worktree の記録なし\n" +
      "- t008「a\\b\tc」: worktree の記録なし\n\n" +
      TAIL,
  );
});

test("hc から状態を読めなかった thread は、動いていないと決めつけずにそう添える", () => {
  thread("t001", { title: "README の修正", terminal: "t900" });
  writeFileSync(join(fake, "get-error"), "");
  assert.equal(
    concurrentThreadsSection(project, ["t002"]),
    "\n## 起動の時点で同じ project で動いている thread\n\n- t001「README の修正」: worktree の記録なし（hc から状態を読めず、動いているかは分からない）\n\n" + TAIL,
  );
  assert.equal(concurrentThreadsSection(project, ["t001"]), "");
});

test("動いている thread が無ければ空", () => {
  assert.equal(concurrentThreadsSection(project, ["t001"]), "");
  thread("t001", { title: "終わった", terminal: "t900" }, false);
  assert.equal(concurrentThreadsSection(project, ["t002"]), "");
});
