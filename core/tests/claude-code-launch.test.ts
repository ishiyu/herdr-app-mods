// thread と coordinator の claude の起動の引数と --settings（src/lib/agent/claude-code/launch.ts）。start・message・open を通した
// argv と --settings の中身は tests/run.sh の test_start_*・test_message_*・test_open_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { coordinatorLaunchOf, shellWord, threadEffort } from "../src/lib/agent/claude-code/launch.ts";

test("shellWord は、シェルが 1 語として読んで元のパスに戻る文字列を返す", () => {
  // ふつうのパス（worktree の = を含む）は printf '%q' と同じくそのまま
  assert.equal(shellWord("/Users/a/repo=tmp-x/core/src/bin/turn-stopped"), "/Users/a/repo=tmp-x/core/src/bin/turn-stopped");
  assert.equal(shellWord("/a b/c"), "/a\\ b/c");
  assert.equal(shellWord("~/x~y"), "\\~/x~y");
  const odd = `~/a b\tc!"#$&'()*;<>?[\\]^\`{|}=,@%+:~`;
  const echoed = spawnSync("bash", ["-c", `printf '%s' ${shellWord(odd)}`], { encoding: "utf8" });
  assert.equal(echoed.stdout, odd);
});

test("threadEffort は opus と sonnet に high を返し、知らない model では投げる", () => {
  assert.equal(threadEffort("opus"), "high");
  assert.equal(threadEffort("sonnet"), "high");
  assert.throws(() => threadEffort("haiku"), { message: "thread の effort を決められない model です: haiku" });
  assert.throws(() => threadEffort(""), { message: "thread の effort を決められない model です: " });
});

test("coordinatorLaunchOf は project のフォルダで claude を起動し、設定フォルダの付け外しと再開の --continue を起動に載せる", () => {
  const base = {
    configDir: "",
    projectDir: "/r/.local/local-projects/demo",
    bin: "/m/bin",
    allowedCommands: ["start"],
    sessionFile: "/r/.local/local-projects/demo/coordinator-session",
    otelAttributes: "a=b",
    skillSettings: {},
    display: "project:demo",
    promptFile: "/r/.local/local-projects/demo/coordinator-prompt.md",
    commandsPluginDir: "/r/.local/local-projects/demo/coordinator-plugin",
    mod: "/m",
    resume: false,
  };
  const fresh = coordinatorLaunchOf(base);
  assert.equal(fresh.cwd, "/r/.local/local-projects/demo");
  assert.equal(fresh.program, "claude");
  assert.deepEqual(fresh.setEnv, []);
  assert.deepEqual(fresh.unsetEnv, ["CLAUDE_CONFIG_DIR"]);
  assert.equal(fresh.args.includes("--continue"), false);
  const resumed = coordinatorLaunchOf({ ...base, configDir: "/sub", resume: true });
  assert.deepEqual(resumed.setEnv, [["CLAUDE_CONFIG_DIR", "/sub"]]);
  assert.deepEqual(resumed.unsetEnv, []);
  assert.deepEqual(resumed.args, [...fresh.args, "--continue"]);
});
