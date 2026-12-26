// thread と coordinator の claude の起動の引数と --settings（agent/src/claude/launch.ts）。start・message・open を通した
// argv と --settings の中身は core/tests/run.sh の test_start_*・test_message_*・test_open_*
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { coordinatorLaunchOf, lightThreadModel, shellWord, threadEffort, threadLaunchArgv, threadLaunchSettings, threadModels } from "../src/claude/launch.ts";

const CLAUDE = fileURLToPath(new URL("../src/claude/", import.meta.url)).replace(/\/$/, "");

function pluginDirs(args: string[]): string[] {
  return args.flatMap((arg, i) => (arg === "--plugin-dir" ? [args[i + 1]] : []));
}

test("shellWord は、シェルが 1 語として読んで元のパスに戻る文字列を返す", () => {
  // ふつうのパス（worktree の = を含む）は printf '%q' と同じくそのまま
  assert.equal(shellWord("/Users/a/repo=tmp-x/agent/src/claude/hooks/turn-stopped"), "/Users/a/repo=tmp-x/agent/src/claude/hooks/turn-stopped");
  assert.equal(shellWord("/a b/c"), "/a\\ b/c");
  assert.equal(shellWord("~/x~y"), "\\~/x~y");
  const odd = `~/a b\tc!"#$&'()*;<>?[\\]^\`{|}=,@%+:~`;
  const echoed = spawnSync("bash", ["-c", `printf '%s' ${shellWord(odd)}`], { encoding: "utf8" });
  assert.equal(echoed.stdout, odd);
});

test("threadModels は start の既定の opus を先頭に opus と sonnet を返し、lightThreadModel はそのうちの sonnet", () => {
  assert.deepEqual(threadModels(), ["opus", "sonnet"]);
  assert.equal(lightThreadModel(), "sonnet");
  // 返した配列を呼び出し側が変えても、次に返す値は変わらない
  threadModels().push("haiku");
  assert.deepEqual(threadModels(), ["opus", "sonnet"]);
});

test("threadLaunchSettings の hook の command は Claude の実装の hooks/ の入口を指し、入口は実行できる", () => {
  const settings = threadLaunchSettings({ bin: "/m/bin", allowedCommands: ["report"], otelAttributes: "a=b", connectorsOff: false });
  const hooks = settings.hooks as Record<string, { hooks: { type: string; command: string }[] }[]>;
  assert.equal(hooks.UserPromptSubmit[0].hooks[0].command, shellWord(`${CLAUDE}/hooks/prompt-submitted`));
  assert.equal(hooks.Stop[0].hooks[0].command, shellWord(`${CLAUDE}/hooks/turn-stopped`));
  for (const name of ["prompt-submitted", "turn-stopped"]) accessSync(`${CLAUDE}/hooks/${name}`, constants.X_OK);
  // 許可の規則は中核の bin のまま
  assert.deepEqual(settings.permissions, { allow: ["Bash(/m/bin/report *)"] });
});

test("threadLaunchArgv は Claude の実装の defer-artifact を --plugin-dir に渡す", () => {
  const argv = threadLaunchArgv({
    configEnv: [],
    model: "opus",
    effort: "high",
    chrome: false,
    lean: false,
    display: "demo/t001 x",
    promptFile: "/p/system-prompt.md",
    settings: {},
    session: "s-1",
    resume: false,
    message: "m",
  });
  assert.deepEqual(pluginDirs(argv), [`${CLAUDE}/defer-artifact`]);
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
    resume: false,
  };
  const fresh = coordinatorLaunchOf(base);
  assert.equal(fresh.cwd, "/r/.local/local-projects/demo");
  assert.equal(fresh.program, "claude");
  assert.deepEqual(fresh.setEnv, []);
  assert.deepEqual(fresh.unsetEnv, ["CLAUDE_CONFIG_DIR"]);
  assert.equal(fresh.args.includes("--continue"), false);
  // command の plugin は project のフォルダの coordinator-plugin（既存の project のため名前を変えない）、Artifact の plugin は実装の置き場
  assert.deepEqual(pluginDirs(fresh.args), ["/r/.local/local-projects/demo/coordinator-plugin", `${CLAUDE}/defer-artifact`]);
  const resumed = coordinatorLaunchOf({ ...base, configDir: "/sub", resume: true });
  assert.deepEqual(resumed.setEnv, [["CLAUDE_CONFIG_DIR", "/sub"]]);
  assert.deepEqual(resumed.unsetEnv, []);
  assert.deepEqual(resumed.args, [...fresh.args, "--continue"]);
});
