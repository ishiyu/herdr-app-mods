// claude が前面で動いている terminal の見分けと、入力欄の読み方（src/lib/claude-terminal.ts）。isClaudeWith は偽の hc を PATH の
// 先頭に置いて確かめる。bin のコマンドを通した送り方（書きかけの退避）は tests/run.sh の test_send_*・test_report_stashes_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeWithIn, inputBoxIsEmpty, inputBoxOf, inputBoxStashed, isClaudeWith } from "../src/lib/claude-terminal.ts";

// macOS の tmpdir は symlink（/var → /private/var）なので、実パスから始める
function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "claude-terminal-")));
}

const live = (argv: unknown[], extra = {}) => ({ address: "t1", state: "live", foreground: { argv }, ...extra });

test("起動引数に prompt のパスがそのままあれば動いているとみなし、live でない・前面が claude でないものはみなさない", () => {
  const prompt = "/nowhere/p/coordinator-prompt.md";
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", prompt]), prompt), true);
  assert.equal(claudeWithIn(live(["/usr/local/bin/claude", "--append-system-prompt-file", prompt]), prompt), true);
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", prompt], { state: "finished" }), prompt), false);
  assert.equal(claudeWithIn(live(["zsh", "-l", prompt]), prompt), false);
  assert.equal(claudeWithIn(live([]), prompt), false);
  assert.equal(claudeWithIn({ address: "t1", state: "live" }, prompt), false);
  assert.equal(claudeWithIn(live(["claude"]), prompt), false);
});

test("古い置き場（新しい置き場への symlink）を通したパスで起動した claude も、フォルダの実体が同じなら動いているとみなす", () => {
  const repo = tempDir();
  mkdirSync(join(repo, ".local/local-projects/demo/threads/t001"), { recursive: true });
  symlinkSync("local-projects", join(repo, ".local/hc-projects"));
  const prompt = join(repo, ".local/local-projects/demo/threads/t001/system-prompt.md");
  const viaOld = join(repo, ".local/hc-projects/demo/threads/t001/system-prompt.md");
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", viaOld, "brief"]), prompt), true);
  // 逆向き（prompt の側が古い置き場を通したパス）も同じ
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", prompt]), viaOld), true);
  // 同じファイル名でも、実体の違うフォルダ（別の thread）の prompt なら動いているとはみなさない
  mkdirSync(join(repo, ".local/local-projects/demo/threads/t002"));
  const other = join(repo, ".local/hc-projects/demo/threads/t002/system-prompt.md");
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", other]), prompt), false);
  // ファイル名が違う要素（coordinator の prompt）は候補にしない
  const coordinator = join(repo, ".local/hc-projects/demo/threads/t001/coordinator-prompt.md");
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", coordinator]), prompt), false);
});

test("フォルダが無い・相対パス・改行を含む要素では実体で比べず、文字列が同じときだけ動いているとみなす", () => {
  const repo = tempDir();
  mkdirSync(join(repo, "p"));
  const prompt = join(repo, "p/system-prompt.md");
  // thread を片付けた後（prompt のフォルダが無い）は、文字列の一致だけで決まる
  const gone = join(repo, "gone/system-prompt.md");
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", gone]), gone), true);
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", `${repo}/p/../gone/system-prompt.md`]), gone), false);
  // 起動引数の要素のフォルダが無い
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", join(repo, "missing/system-prompt.md")]), prompt), false);
  // 相対パスは claude の作業フォルダが分からないので、手元の作業フォルダから見たフォルダと比べない
  const cwd = process.cwd();
  try {
    process.chdir(repo);
    assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", "p/system-prompt.md"]), prompt), false);
  } finally {
    process.chdir(cwd);
  }
  // 改行を含む要素（thread の最初のメッセージ）は、最後の名前が prompt のファイル名でも候補にしない
  assert.equal(claudeWithIn(live(["claude", `${repo}/p/x\n${repo}/p/system-prompt.md`]), prompt), false);
  // ほかの候補の実体を作れなくても、後ろの要素が文字列で同じなら動いている
  assert.equal(claudeWithIn(live(["claude", join(repo, "missing/system-prompt.md"), prompt]), prompt), true);
});

// 偽の hc。get-<terminal>.json があればそれを出し、get-error があれば 1、無ければ not_found で 3 で終わる
const FAKE_HC = `#!/bin/bash
if [[ -f "$FAKE_HC/get-error" ]]; then echo "connection refused" >&2; exit 1; fi
if [[ -f "$FAKE_HC/get-$2.json" ]]; then cat "$FAKE_HC/get-$2.json"; exit 0; fi
echo '{"error":{"kind":"not_found"}}'
exit 3
`;
let fake = "";
const saved = { PATH: process.env.PATH, FAKE_HC: process.env.FAKE_HC };
beforeEach(() => {
  fake = tempDir();
  writeFileSync(join(fake, "hc"), FAKE_HC);
  chmodSync(join(fake, "hc"), 0o755);
  process.env.PATH = `${fake}:${saved.PATH}`;
  process.env.FAKE_HC = fake;
});
afterEach(() => {
  process.env.PATH = saved.PATH;
  if (saved.FAKE_HC === undefined) delete process.env.FAKE_HC;
  else process.env.FAKE_HC = saved.FAKE_HC;
});

test("isClaudeWith は動いている・動いていない（terminal が無いのを含む）・hc から読めないを分けて返す", () => {
  const prompt = "/p/coordinator-prompt.md";
  writeFileSync(join(fake, "get-t1.json"), JSON.stringify(live(["claude", "--append-system-prompt-file", prompt])));
  writeFileSync(join(fake, "get-t2.json"), JSON.stringify(live(["zsh"])));
  writeFileSync(join(fake, "get-t3.json"), "{書きかけ");
  assert.equal(isClaudeWith("t1", prompt), "running");
  assert.equal(isClaudeWith("t2", prompt), "stopped");
  assert.equal(isClaudeWith("t9", prompt), "stopped");
  assert.equal(isClaudeWith("t3", prompt), "stopped");
  writeFileSync(join(fake, "get-error"), "");
  assert.equal(isClaudeWith("t1", prompt), "unreadable");
});

// claude の画面。入力欄は「❯」と NBSP の後ろに本文を置き、罫線で挟む。上の会話にも「❯」で始まる user の入力を置く
function screen(box: string, above = ""): string {
  const rule = "────────────────────";
  return `❯ 前に送った入力\n⏺ 応答\n${above}\n${rule}\n❯\u00a0${box}\n${rule}\n  ⏵⏵ auto mode on`;
}

test("入力欄は画面の最後の「❯」の行から下の罫線の手前までで、罫線で閉じていなければ見つからない", () => {
  assert.equal(inputBoxOf(screen("書きかけ")), "❯\u00a0書きかけ");
  assert.equal(inputBoxOf(`${screen("1 行目")}`.replace("1 行目", "1 行目\n  2 行目")), "❯\u00a01 行目\n  2 行目");
  assert.equal(inputBoxOf("❯ 入力中\nまだ罫線が無い"), null);
});

test("NBSP と空白だけの入力欄と、キューのヒントの出た入力欄は空とみなす", () => {
  assert.equal(inputBoxIsEmpty("❯\u00a0"), true);
  assert.equal(inputBoxIsEmpty("❯\u00a0\u3000 "), true);
  assert.equal(inputBoxIsEmpty("❯\u00a0Press up to edit queued messages"), true);
  assert.equal(inputBoxIsEmpty("❯\u00a0書きかけ"), false);
});

test("退避の印は入力欄の上の罫線のすぐ上の行の右端だけで見る", () => {
  assert.equal(inputBoxStashed(screen("", "                                      › stashed")), true);
  assert.equal(inputBoxStashed(screen("候補", "   1 new message · draft stashed  ")), true);
  assert.equal(inputBoxStashed(screen("")), false);
  assert.equal(inputBoxStashed(`⏺ 退避の印は draft stashed\n\n${screen("")}`), false);
});
