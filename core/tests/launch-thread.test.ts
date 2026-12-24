// thread の起動（src/lib/launch-thread.ts）。run.sh と同じ偽物の hc・sleep（tests/stubs/。PATH から実行されると単独で動く）を
// PATH の先頭に置き、起動の成功・取り消しの送り直し・60 回待って終わらせる・hc run の失敗の後の terminal の停止と、その下の関数を
// 確かめる。start を通した呼ばれ方（hc run の argv・--settings の中身・thread.json）は tests/run.sh の test_start_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  inputBoxHolds,
  launchThread,
  type LaunchOptions,
  shellWord,
  terminalsOfSession,
  threadEffort,
  turnProgressAfter,
  withoutSpaces,
} from "../src/lib/launch-thread.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "src", "bin");
const SESSION = "aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb";
const KEYS = ["PATH", "STUB_LOG", "STUB_STATE", "STUB_CORE_CLAUDE_CONFIG_DIR", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

let t = "";
let state = "";
let dir = "";

beforeEach(() => {
  t = mkdtempSync(join(tmpdir(), "launch-thread-"));
  state = join(t, "state");
  mkdirSync(state);
  writeFileSync(join(state, "next-address"), "t900\n");
  writeFileSync(join(t, "log"), "");
  process.env.PATH = `${join(HERE, "stubs")}:${saved.PATH}`;
  process.env.STUB_LOG = join(t, "log");
  process.env.STUB_STATE = state;
  process.env.CLAUDE_CONFIG_DIR = join(t, "claude-config");
  process.env.STUB_CORE_CLAUDE_CONFIG_DIR = join(t, "claude-config");
  process.env.XDG_CONFIG_HOME = join(t, "config");
  process.env.XDG_STATE_HOME = join(t, "state-home");
  mkdirSync(join(t, "config", "local-projects"), { recursive: true });
  writeFileSync(join(t, "config", "local-projects", "thread-skills.txt"), "");
  const project = join(t, "demo");
  dir = join(project, "threads", "t001");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, "project.json"), '{"name":"demo","threadConnectors":false}\n');
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function options(overrides: Partial<LaunchOptions> = {}): LaunchOptions {
  return {
    dir,
    bin: BIN,
    model: "opus",
    chrome: false,
    lean: false,
    display: "demo/t001 題名",
    message: "README を直す\n2 行目",
    session: SESSION,
    extraArgs: ["--session-id", SESSION],
    ...overrides,
  };
}

// 偽物の hc が記録した呼び出し（JSON の配列の 1 行ずつ）
function calls(): string[][] {
  return readFileSync(join(t, "log"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as string[]);
}
const count = (call: string[]) => calls().filter((c) => JSON.stringify(c) === JSON.stringify(call)).length;

// console.error に出した文を集めながら fn を呼ぶ
function capturingErrors<T>(fn: () => T): { value: T; errors: string } {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => lines.push(args.join(" "));
  try {
    return { value: fn(), errors: lines.join("\n") };
  } finally {
    console.error = original;
  }
}

// claude の画面。入力欄（❯ の行から下の罫線の手前まで）に <入力欄> を置く
function claudeScreen(box: string): string {
  return `会話\n──────\n❯\u00a0${box}\n──────\n  ? for shortcuts\n`;
}

test("最初のメッセージの後に API への送信が会話の記録に入ったら、terminal の番号を返す", () => {
  const { value, errors } = capturingErrors(() => launchThread(options()));
  assert.equal(value, "t900");
  assert.equal(errors, "");
  const run = calls().find((c) => c[1] === "run");
  assert.ok(run);
  assert.deepEqual(run.slice(run.indexOf("--") + 1, run.indexOf("--settings")), [
    "claude",
    "--model",
    "opus",
    "--effort",
    "high",
    "--no-chrome",
    "--permission-mode",
    "auto",
    "--disallowedTools",
    "Workflow,ScheduleWakeup,ReportFindings,ListAgents,ShareOnboardingGuide",
    "--name",
    "demo/t001 題名",
    "--append-system-prompt-file",
    `${dir}/system-prompt.md`,
  ]);
  assert.deepEqual(run.slice(run.indexOf("--settings") + 2), ["--plugin-dir", join(HERE, "..", "src", "defer-artifact"), "--session-id", SESSION, "README を直す\n2 行目"]);
  // キーの並びは jq -nc と同じ。threadConnectors が false の project では connector を切る
  assert.deepEqual(Object.keys(JSON.parse(run[run.indexOf("--settings") + 1])), [
    "permissions",
    "hooks",
    "autoMemoryEnabled",
    "promptSuggestionEnabled",
    "env",
    "disableClaudeAiConnectors",
  ]);
  assert.equal(count(["hc", "kill", "t900"]), 0);
});

test("取り消されて入力欄に戻った最初のメッセージは、Enter で送り直す", () => {
  writeFileSync(join(state, "run-cancels"), "2\n");
  writeFileSync(join(state, "read-screen"), claudeScreen("README を直す\n  2 行目"));
  const { value, errors } = capturingErrors(() => launchThread(options()));
  assert.equal(value, "t900");
  assert.equal(count(["hc", "keys", "t900", "enter"]), 2);
  assert.match(errors, /Enter で送り直しました（2 回目）。/);
  assert.match(errors, /送り直した後にターンが始まったので、対応は要りません。$/);
});

test("60 回待ってもターンが始まらなければ、terminal を終わらせて null を返す", () => {
  writeFileSync(join(state, "run-dialog"), "");
  const { value, errors } = capturingErrors(() => launchThread(options()));
  assert.equal(value, null);
  // 1 秒おきに状態を読む回数で数える（偽物の sleep は待たない）
  assert.equal(count(["hc", "get", "t900", "--json"]), 60);
  assert.equal(count(["hc", "kill", "t900"]), 1);
  assert.match(errors, /最初のメッセージが会話の記録に入っていないので終わらせました/);
  assert.match(errors, /TRUST DIALOG SCREEN/);
  assert.match(errors, /同じコマンドを繰り返さないでください。$/);
});

test("起動した後に投げた失敗（sleep を起動できない）でも、terminal を止めて null を返す", () => {
  writeFileSync(join(state, "run-dialog"), "");
  // PATH を、偽物の hc と、その kill が使う jq の入口だけにする。待ちの sleep は見つからず、spawn が投げる
  const jq = spawnSync("bash", ["-c", "command -v jq"], { encoding: "utf8", env: { ...process.env, PATH: saved.PATH } }).stdout.trim();
  const only = join(t, "only-bin");
  mkdirSync(only);
  writeFileSync(join(only, "hc"), `#!/bin/bash\nexec /bin/bash ${join(HERE, "stubs", "hc")} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(only, "jq"), `#!/bin/bash\nexec ${jq} "$@"\n`, { mode: 0o755 });
  process.env.PATH = only;
  const { value, errors } = capturingErrors(() => launchThread(options()));
  assert.equal(value, null);
  assert.equal(count(["hc", "kill", "t900"]), 1);
  assert.match(errors, /sleep/);
  assert.match(errors, /terminal t900）を起動した後に上の理由で失敗したので終わらせました。.*同じコマンドを繰り返さないでください。$/);
});

test("hc run が失敗を返しても terminal が作られていれば、会話の id の印で探して止める", () => {
  writeFileSync(join(state, "run-fails-late"), "");
  const { value, errors } = capturingErrors(() => launchThread(options()));
  assert.equal(value, null);
  assert.deepEqual(calls().filter((c) => c[1] === "ls" || c[1] === "kill").map((c) => c.slice(1, 3)), [
    ["ls", "--json"],
    ["kill", "t900"],
  ]);
  assert.match(errors, /registry persistence timed out/);
  assert.match(errors, /それでも作られていた terminal（t900）を止めました。thread を起動できていないので、同じコマンドで起動し直してください。$/);
});

test("hc run が失敗して terminal も作られていなければ、そう出して null を返す", () => {
  writeFileSync(join(state, "run-fails"), "");
  const { value, errors } = capturingErrors(() => launchThread(options()));
  assert.equal(value, null);
  assert.equal(count(["hc", "kill", "t900"]), 0);
  assert.match(errors, /terminal は作られていませんでした。/);
});

test("再開（--resume）では、同じ会話の claude が記録に無い terminal で動いていれば起動しない", () => {
  writeFileSync(join(dir, "thread.json"), '{"terminal":"t800"}\n');
  writeFileSync(
    join(state, "get-t700.json"),
    JSON.stringify({ address: "t700", state: "live", labels: { "thread.session": SESSION }, foreground: { argv: ["claude", "--resume", SESSION] } }),
  );
  const { value, errors } = capturingErrors(() => launchThread(options({ extraArgs: ["--resume", SESSION] })));
  assert.equal(value, null);
  assert.equal(calls().filter((c) => c[1] === "run").length, 0);
  assert.match(errors, /thread\.json に記録の無い terminal（t700）で動いているので、もう 1 本は起動していません。/);
});

test("terminalsOfSession は、印の付いた terminal のうち前面で会話の id を渡された claude が動いているものだけを返す", () => {
  const put = (address: string, argv: string[], extra: object = {}) =>
    writeFileSync(join(state, `get-${address}.json`), JSON.stringify({ address, state: "live", labels: { "thread.session": SESSION }, foreground: { argv }, ...extra }));
  put("t1", ["/opt/bin/claude", "--session-id", SESSION]);
  put("t2", ["zsh"]);
  put("t3", ["claude", "--session-id", "other"]);
  assert.deepEqual(terminalsOfSession(SESSION), ["t1"]);
  writeFileSync(join(state, "ls-fails"), "");
  assert.equal(terminalsOfSession(SESSION), null);
});

test("turnProgressAfter は、バイトで数えた位置より後ろの行だけで、メッセージと API への送信を見る", () => {
  const file = join(t, "claude-config", "projects", "stub", `${SESSION}.jsonl`);
  assert.equal(turnProgressAfter(SESSION, 0), "none");
  mkdirSync(dirname(file), { recursive: true });
  // 前の会話の行（多バイトの字を含む）。--resume ではここより後ろだけを見る
  const before = '{"type":"user","message":{"content":"前の入力"}}\n{"type":"assistant"}\n';
  writeFileSync(file, before);
  const offset = Buffer.byteLength(before);
  assert.equal(turnProgressAfter(SESSION, 0), "started");
  assert.equal(turnProgressAfter(SESSION, offset), "none");
  // 書きかけの行・api-request-blob は数えない
  writeFileSync(file, `${before}{"type":"user","message":{"content":"新しい"}}\n{"type":"api-request-blob"}\n{"type":"api-requ`);
  assert.equal(turnProgressAfter(SESSION, offset), "received");
  writeFileSync(file, `${before}{"type":"user"}\n{"type":"api-request-shape"}\n`);
  assert.equal(turnProgressAfter(SESSION, offset), "started");
});

test("withoutSpaces は IFS の 4 字と NBSP だけを除く", () => {
  assert.equal(withoutSpaces(" a\tb\nc\rd\u00a0e\u3000f"), "abcde\u3000f");
});

test("inputBoxHolds は、空白を除いた入力欄の中身が本文の末尾と一致するかで見る", () => {
  assert.equal(inputBoxHolds(claudeScreen("2 行目"), "README を直す\n2 行目"), true);
  assert.equal(inputBoxHolds(claudeScreen("直す\n  2 行\n  目"), "README を直す\n2 行目"), true);
  assert.equal(inputBoxHolds(claudeScreen("別の書きかけ"), "README を直す\n2 行目"), false);
  // 空の入力欄は、どの本文の末尾とも一致するとみなさない
  assert.equal(inputBoxHolds(claudeScreen(""), "README を直す"), false);
  assert.equal(inputBoxHolds("入力欄の無い画面", "README を直す"), false);
});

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
