// claude が前面で動いている terminal の見分けと、入力欄の読み方（src/lib/agent/claude-code/ の foreground.ts・input-box.ts・draft.ts）。
// isClaudeWith・sendNowKeepingDraft は偽の hc を PATH の先頭に置いて確かめる。bin のコマンドを通した送り方（書きかけの退避）は
// tests/run.sh の test_send_*・test_report_stashes_*・test_answer_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendNowKeepingDraft } from "../src/lib/agent/claude-code/draft.ts";
import { claudeWithIn, isClaudeWith } from "../src/lib/agent/claude-code/foreground.ts";
import { inputBoxHolds, inputBoxIsEmpty, inputBoxOf, inputBoxStashed, withoutSpaces } from "../src/lib/agent/claude-code/input-box.ts";

// macOS の tmpdir は symlink（/var → /private/var）なので、実パスから始める
function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "claude-code-terminal-")));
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

test("置き場への symlink を通したパスで起動した claude も、フォルダの実体が同じなら動いているとみなす", () => {
  const repo = tempDir();
  mkdirSync(join(repo, ".local/local-projects/demo/threads/t001"), { recursive: true });
  symlinkSync("local-projects", join(repo, ".local/linked-projects"));
  const prompt = join(repo, ".local/local-projects/demo/threads/t001/system-prompt.md");
  const viaLink = join(repo, ".local/linked-projects/demo/threads/t001/system-prompt.md");
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", viaLink, "brief"]), prompt), true);
  // 逆向き（prompt の側が symlink を通したパス）も同じ
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", prompt]), viaLink), true);
  // 同じファイル名でも、実体の違うフォルダ（別の thread）の prompt なら動いているとはみなさない
  mkdirSync(join(repo, ".local/local-projects/demo/threads/t002"));
  const other = join(repo, ".local/linked-projects/demo/threads/t002/system-prompt.md");
  assert.equal(claudeWithIn(live(["claude", "--append-system-prompt-file", other]), prompt), false);
  // ファイル名が違う要素（coordinator の prompt）は候補にしない
  const coordinator = join(repo, ".local/linked-projects/demo/threads/t001/coordinator-prompt.md");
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

// 偽の hc。呼ばれた引数を 1 回 1 行で calls に足す。
//   get   get-<terminal>.json があればそれを出し、get-error があれば 1、無ければ not_found で 3 で終わる
//   read  screen を出す。read-error があれば 1 で終わる
//   keys・send  keys-error・send-error があれば 1 で終わる
const FAKE_HC = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_HC/calls"
case "$1" in
  get)
    if [[ -f "$FAKE_HC/get-error" ]]; then echo "connection refused" >&2; exit 1; fi
    if [[ -f "$FAKE_HC/get-$2.json" ]]; then cat "$FAKE_HC/get-$2.json"; exit 0; fi
    echo '{"error":{"kind":"not_found"}}'
    exit 3
    ;;
  read)
    if [[ -f "$FAKE_HC/read-error" ]]; then exit 1; fi
    cat "$FAKE_HC/screen"
    ;;
  keys | send)
    if [[ -f "$FAKE_HC/$1-error" ]]; then exit 1; fi
    ;;
esac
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

test("withoutSpaces は IFS の 4 字と NBSP だけを除く", () => {
  assert.equal(withoutSpaces(" a\tb\nc\rd\u00a0e\u3000f"), "abcde\u3000f");
});

// claude の画面。入力欄（❯ の行から下の罫線の手前まで）に <入力欄> を置く
function claudeScreen(box: string): string {
  return `会話\n──────\n❯\u00a0${box}\n──────\n  ? for shortcuts\n`;
}

test("inputBoxHolds は、空白を除いた入力欄の中身が本文の末尾と一致するかで見る", () => {
  assert.equal(inputBoxHolds(claudeScreen("2 行目"), "README を直す\n2 行目"), true);
  assert.equal(inputBoxHolds(claudeScreen("直す\n  2 行\n  目"), "README を直す\n2 行目"), true);
  assert.equal(inputBoxHolds(claudeScreen("別の書きかけ"), "README を直す\n2 行目"), false);
  // 空の入力欄は、どの本文の末尾とも一致するとみなさない
  assert.equal(inputBoxHolds(claudeScreen(""), "README を直す"), false);
  assert.equal(inputBoxHolds("入力欄の無い画面", "README を直す"), false);
});

// sendNowKeepingDraft が hc に渡した引数。1 回 1 行
function calls(): string[] {
  return existsSync(join(fake, "calls")) ? readFileSync(join(fake, "calls"), "utf8").trimEnd().split("\n") : [];
}
// coordinator の claude が t1 で動き、状態が state（省けば状態が無い）、画面が text の形にする
function coordinator(text: string, state?: string): void {
  const status = state === undefined ? {} : { status: { app: "claude-code", state } };
  writeFileSync(join(fake, "get-t1.json"), JSON.stringify(live(["claude"], status)));
  writeFileSync(join(fake, "screen"), `${text}\n`);
}

test("sendNowKeepingDraft は許可の確認で止まった相手に、キーも本文も送らずに blocked を返す", () => {
  coordinator(screen("書きかけ"), "blocked");
  assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "blocked");
  assert.deepEqual(calls(), ["get t1 --json"]);
});

test("sendNowKeepingDraft は入力欄に書きかけか候補があれば、待たずに Ctrl+S を 1 回押してから送る", () => {
  coordinator(screen("書きかけ"), "idle");
  assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "sent");
  assert.deepEqual(calls(), ["get t1 --json", "read t1 --lines 0", "keys t1 ctrl+s", "send t1 t001 は A"]);
});

test("sendNowKeepingDraft は退避が既にある・入力欄が空・入力欄が見えないときは押さずに送る", () => {
  for (const text of [screen("書きかけ", "   1 new message · draft stashed"), screen(""), screen("Press up to edit queued messages"), "❯ 入力中\nまだ罫線が無い"]) {
    rmSync(join(fake, "calls"), { force: true });
    coordinator(text);
    assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "sent", text);
    assert.deepEqual(calls(), ["get t1 --json", "read t1 --lines 0", "send t1 t001 は A"], text);
  }
});

test("sendNowKeepingDraft は hc の状態・画面・キー・送信のどれかが失敗したら failed を返し、その後の hc を呼ばない", () => {
  const steps = ["get t1 --json", "read t1 --lines 0", "keys t1 ctrl+s", "send t1 t001 は A"];
  for (const [i, failure] of ["get-error", "read-error", "keys-error", "send-error"].entries()) {
    rmSync(join(fake, "calls"), { force: true });
    coordinator(screen("書きかけ"));
    writeFileSync(join(fake, failure), "");
    assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "failed", failure);
    assert.deepEqual(calls(), steps.slice(0, i + 1), failure);
    rmSync(join(fake, failure));
  }
});
