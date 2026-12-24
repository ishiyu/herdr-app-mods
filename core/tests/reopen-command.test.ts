// coordinator を新しい会話で開き直すコマンド（src/lib/reopen-command.ts）。open と handoff --exit を通した文は tests/run.sh の
// test_open_tells_reopen_command_before_claude・test_handoff_exit_starts_helper_and_tells_reopen_command
import { test } from "node:test";
import assert from "node:assert/strict";
import { reopenCommand } from "../src/lib/reopen-command.ts";

test("pj の alias の形と、pj が無いときの bin/pj の絶対パスの形を、Markdown のコードの印で囲んで並べる", () => {
  assert.equal(
    reopenCommand("demo", "/repo/core/src/bin"),
    "`pj open demo --new`（pj が無ければ `/repo/core/src/bin/pj open demo --new`。repo の中で打つ）",
  );
});

test("bin は渡されたパスのまま使う（古いパスから開いた project では古いパス）", () => {
  assert.equal(
    reopenCommand("a-1", "/repo/project-threads/bin"),
    "`pj open a-1 --new`（pj が無ければ `/repo/project-threads/bin/pj open a-1 --new`。repo の中で打つ）",
  );
});
