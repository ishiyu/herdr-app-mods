// skill の一覧を名前だけにする settings と、覚える skill の名前（agent/src/claude/skill-overrides.ts）。thread の起動を通した効き方
// （hc run の --settings の skillOverrides）は core/tests/run.sh の test_start_keeps_listed_skills_and_makes_others_name_only など
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { namesOf, rememberThreadSkillNames, withKeptSkills, withThreadSkills } from "../src/claude/skill-overrides.ts";

const KEYS = ["CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "HOME"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const SESSION = "s-1";

let t = "";
let config = "";
let seenFile = "";

beforeEach(() => {
  t = mkdtempSync(join(tmpdir(), "skill-overrides-"));
  config = join(t, "claude-config");
  process.env.CLAUDE_CONFIG_DIR = config;
  process.env.XDG_CONFIG_HOME = join(t, "config");
  process.env.XDG_STATE_HOME = join(t, "state-home");
  seenFile = join(t, "state-home", "local-projects", "thread-skill-names.txt");
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function skills(...dirs: string[]): void {
  for (const d of dirs) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "SKILL.md"), "---\nname: x\n---\n");
  }
}

function put(path: string, text: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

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

test("namesOf は jq と同じく、# から後ろと前後の空白（jq の \\s）を除き、空の行を飛ばす", () => {
  assert.deepEqual(namesOf("# 見出し\n  kept  # 後ろ\n\n\u3000full\u00a0\n\u0085next\r\n\ufeffbom\n#a\rb\n"), ["kept", "full", "next", "\ufeffbom"]);
});

test("見える skill のうち、残すファイルと user 設定の skillOverrides に無いものを、コードポイントの順に名前だけにする", () => {
  const repo = join(t, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const work = join(repo, "a", "b");
  skills(
    join(config, "skills", "kept"),
    join(config, "skills", "dropped"),
    join(config, "skills", "hidden"),
    join(config, "skills", "synced", "bucket", "pdf"),
    join(repo, ".claude", "skills", "repo-skill"),
    join(repo, "a", ".claude", "skills", "mid"),
    join(work, ".claude", "skills", "\u{1F600}emoji"),
    join(work, ".claude", "skills", "\uFF5Afull"),
    // git の最上位より上は読まない
    join(t, ".claude", "skills", "above"),
  );
  mkdirSync(join(config, "skills", "no-skill-md"), { recursive: true });
  put(join(config, "settings.json"), '{"skillOverrides":{"hidden":"off"}}');
  put(seenFile, "seen\n");
  const keep = put(join(t, "keep.txt"), "kept\n");
  const settings = { permissions: {}, env: {} };
  const result = withKeptSkills(settings, keep, work, "一覧", "止めました");
  assert.deepEqual(result, {
    permissions: {},
    env: {},
    skillOverrides: {
      "anthropic-skills:pdf": "name-only",
      dropped: "name-only",
      mid: "name-only",
      "repo-skill": "name-only",
      seen: "name-only",
      "\uFF5Afull": "name-only",
      "\u{1F600}emoji": "name-only",
    },
  });
  // JSON にしたときの並びもコードポイントの順（jq の unique と同じ。UTF-16 の単位で比べると U+FF5A が U+1F600 の後ろになる）
  assert.deepEqual(Object.keys((result as { skillOverrides: object }).skillOverrides).slice(-2), ["\uFF5Afull", "\u{1F600}emoji"]);
});

test("名前だけにする skill が無ければ、settings をそのまま返す", () => {
  const work = join(t, "work");
  mkdirSync(join(work, ".git"), { recursive: true });
  skills(join(config, "skills", "kept"));
  const settings = { a: 1 };
  assert.deepEqual(withKeptSkills(settings, put(join(t, "keep.txt"), "kept"), work, "一覧", "止めました"), { a: 1 });
});

test("読めないファイルがあれば、組み立てられないことと止めたことを出して null を返す", () => {
  const work = join(t, "work");
  mkdirSync(join(work, ".git"), { recursive: true });
  const keep = put(join(t, "keep.txt"), "kept");
  put(join(config, "settings.json"), "{壊れた");
  const broken = capturingErrors(() => withKeptSkills({}, keep, work, "thread の skill の一覧", "thread を起動していません。"));
  assert.equal(broken.value, null);
  assert.match(broken.errors, new RegExp(`thread の skill の一覧を組み立てられない（${keep}・${config}/settings.json・/dev/null のどれかを読めない）ので、thread を起動していません。$`));
  put(join(config, "settings.json"), "{}");
  chmodSync(keep, 0o000);
  assert.equal(capturingErrors(() => withKeptSkills({}, keep, work, "一覧", "止めました")).value, null);
});

test("withThreadSkills は、残すファイルが無ければ Claude の実装の雛形（templates/thread-skills.txt）から作ったことを出して、その一覧で組み立てる", () => {
  const work = join(t, "work");
  mkdirSync(join(work, ".git"), { recursive: true });
  // research は雛形に載っている skill
  skills(join(config, "skills", "research"), join(config, "skills", "dropped"));
  const { value, errors } = capturingErrors(() => withThreadSkills({}, work));
  const file = join(t, "config", "local-projects", "thread-skills.txt");
  assert.equal(readFileSync(file, "utf8"), readFileSync(fileURLToPath(new URL("../src/claude/templates/thread-skills.txt", import.meta.url)), "utf8"));
  assert.match(errors, new RegExp(`雛形から ${file} を作りました（載せていない skill は名前だけになります）。このことを user に 1 行で伝えてください。$`));
  assert.deepEqual(value, { skillOverrides: { dropped: "name-only" } });
  // 作れなければ起動を止める
  mkdirSync(join(t, "config2"));
  writeFileSync(join(t, "config2", "local-projects"), "フォルダでない");
  process.env.XDG_CONFIG_HOME = join(t, "config2");
  const failed = capturingErrors(() => withThreadSkills({}, work));
  assert.equal(failed.value, null);
  assert.match(failed.errors, /を雛形から作れないので、thread を起動していません。このことを user に 1 行で伝えてください。$/);
});

test("rememberThreadSkillNames は、位置より後ろの skill の一覧の名前のうち覚えていないものを、コードポイントの順に足す", () => {
  const transcript = join(config, "projects", "p", `${SESSION}.jsonl`);
  const listing = (names: string[]) => `${JSON.stringify({ type: "attachment", attachment: { type: "skill_listing", names } })}\n`;
  const before = listing(["前の会話の名前"]);
  put(transcript, `${before}${listing(["zeta", "kept", "alpha"])}{"type":"attachment","attachment":{"type":"skill_listing","na`);
  // 手で置いたファイルの最後の行に改行が無ければ、先に改行を足す
  put(seenFile, "kept");
  assert.equal(rememberThreadSkillNames(SESSION, Buffer.byteLength(before)), true);
  assert.equal(readFileSync(seenFile, "utf8"), "kept\nalpha\nzeta\n");
  // 足す名前が無ければ変えない
  assert.equal(rememberThreadSkillNames(SESSION, Buffer.byteLength(before)), true);
  assert.equal(readFileSync(seenFile, "utf8"), "kept\nalpha\nzeta\n");
});

test("rememberThreadSkillNames は、ファイルが無ければ作り、書けなければ理由を出して false を返す", () => {
  put(join(config, "projects", "p", `${SESSION}.jsonl`), `${JSON.stringify({ type: "attachment", attachment: { type: "skill_listing", names: ["b", "a"] } })}\n`);
  assert.equal(rememberThreadSkillNames(SESSION, 0), true);
  assert.equal(readFileSync(seenFile, "utf8"), "a\nb\n");
  chmodSync(seenFile, 0o444);
  const { value, errors } = capturingErrors(() => rememberThreadSkillNames(SESSION, 0));
  assert.equal(value, false);
  assert.match(errors, /EACCES/);
  // 会話の記録が無ければ false
  assert.equal(rememberThreadSkillNames("no-such-session", 0), false);
  assert.equal(existsSync(join(config, "projects", "p", "no-such-session.jsonl")), false);
});
