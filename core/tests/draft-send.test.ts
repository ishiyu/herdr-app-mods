// 中核の送る関数（src/lib/agent/draft-send.ts）。入力欄の様子を順に返す偽の agent と、偽の hc・tern・sleep（PATH の先頭と TERN_EXE）
// で、host の答え（人の打鍵の途切れを待つか）ごとに、待ち・退避のキー・本文の順と、許可待ちの断りを確かめる。
// 偽の agent の入力欄の読み取り・偽の hc・tern・sleep の呼び出しは、呼ばれた順に 1 回 1 行で calls に足す。
// bin のコマンドを通した hc 版の送り方（期待する値をいまのまま保つ）は tests/run.sh の test_send_*・test_report_stashes_*・
// test_answer_*・test_message_chrome_*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendNowKeepingDraft } from "../src/lib/agent/agent.ts";
import type { InputBoxState } from "../src/lib/agent/agent.ts";
import {
  DRAFT_GIVE_UP_SEC,
  DRAFT_POLL_SEC,
  DRAFT_WAIT_SEC,
  draftBeforeStopWith,
  type DraftAgent,
  sendKeepingDraftWith,
  sendNowKeepingDraftWith,
} from "../src/lib/agent/draft-send.ts";
import { useHost } from "../src/lib/host.ts";

// 偽の hc:
//   get   get-<terminal>.json があればそれを出し、get-error があれば 1、無ければ not_found で 3 で終わる
//   read  screen を出す。read-error があれば 1 で終わる
//   keys・send  keys-error・send-error があれば 1 で終わる
const FAKE_HC = `#!/bin/bash
printf 'hc %s\\n' "$*" >> "$FAKE/calls"
case "$1" in
  get)
    if [[ -f "$FAKE/get-error" ]]; then echo "connection refused" >&2; exit 1; fi
    if [[ -f "$FAKE/get-$2.json" ]]; then cat "$FAKE/get-$2.json"; exit 0; fi
    echo '{"error":{"kind":"not_found"}}'
    exit 3
    ;;
  read)
    if [[ -f "$FAKE/read-error" ]]; then exit 1; fi
    cat "$FAKE/screen"
    ;;
  keys | send)
    if [[ -f "$FAKE/$1-error" ]]; then exit 1; fi
    ;;
esac
`;
// 偽の tern。agents --json は agents.json を出す。send は send-error があれば 1 で終わる
const FAKE_TERN = `#!/bin/bash
printf 'tern %s\\n' "$*" >> "$FAKE/calls"
case "$1" in
  agents) cat "$FAKE/agents.json" ;;
  send) if [[ -f "$FAKE/send-error" ]]; then exit 1; fi ;;
esac
`;
const FAKE_SLEEP = `#!/bin/bash
printf 'sleep %s\\n' "$*" >> "$FAKE/calls"
`;

let fake = "";
const saved = { PATH: process.env.PATH, FAKE: process.env.FAKE, TERN_EXE: process.env.TERN_EXE };

beforeEach(() => {
  // macOS の tmpdir は symlink（/var → /private/var）なので、実パスから始める
  fake = realpathSync(mkdtempSync(join(tmpdir(), "draft-send-")));
  for (const [name, script] of [
    ["hc", FAKE_HC],
    ["tern", FAKE_TERN],
    ["sleep", FAKE_SLEEP],
  ]) {
    writeFileSync(join(fake, name), script);
    chmodSync(join(fake, name), 0o755);
  }
  process.env.PATH = `${fake}:${saved.PATH}`;
  process.env.FAKE = fake;
  process.env.TERN_EXE = join(fake, "tern");
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function calls(): string[] {
  return existsSync(join(fake, "calls")) ? readFileSync(join(fake, "calls"), "utf8").trimEnd().split("\n") : [];
}

// hc 版の host で、t1 の agent の状態を state にする（省けば状態が無い）
function hcHost(state?: string): void {
  useHost("herdr");
  const status = state === undefined ? {} : { status: { app: "agent", state } };
  writeFileSync(join(fake, "get-t1.json"), JSON.stringify({ address: "t1", state: "live", ...status }));
}

// Tern 版の host で、ブロック t1 の agent の状態を Tern の state（working・waiting_input・idle）にする
function ternHost(state: string): void {
  useHost("tern");
  writeFileSync(join(fake, "agents.json"), JSON.stringify([{ pane: "t1", state }]));
}

// 入力欄を読むたびに states を先頭から順に返し、尽きたら最後を返し続ける偽の agent。読んだことを calls に足す。
// onRead は n 回目（1 始まり）に読んだときに呼ぶ（待つ間に相手の状態が変わる場面を作る）
function agentWith(states: InputBoxState[], onRead: (n: number) => void = () => {}): DraftAgent {
  let n = 0;
  return {
    stashKey: "stash-key",
    inputBoxStateOf(terminal: string): InputBoxState {
      n++;
      appendFileSync(join(fake, "calls"), `read ${terminal}\n`);
      onRead(n);
      return states[Math.min(n, states.length) - 1];
    },
  };
}

const filled = (box: string): InputBoxState => ({ kind: "filled", box });
const stashed = (box: string): InputBoxState => ({ kind: "stashed", box });
const UNREADABLE: InputBoxState = { kind: "unreadable", readFailed: false };
const READ_FAILED: InputBoxState = { kind: "unreadable", readFailed: true };
const EMPTY: InputBoxState = { kind: "empty" };

// 入力欄が変わらなくなるまでに読む回数（変わらなくなった回を含む）と、その間の sleep の回数
const READS_UNTIL_LEFT_ALONE = DRAFT_WAIT_SEC / DRAFT_POLL_SEC + 1;
const SLEEP = `sleep ${DRAFT_POLL_SEC}`;

// read と sleep が交互に、read が reads 回並ぶ
function readsAndSleeps(reads: number): string[] {
  return Array.from({ length: reads }, (_, i) => (i === 0 ? ["read t1"] : [SLEEP, "read t1"])).flat();
}

const TERN_SENT = ["tern send t1 text 本文", "tern send t1 keys Enter"];

test("host によらず、相手が blocked なら本文もキーも送らずに失敗し、入力欄も読まない", () => {
  for (const host of [() => hcHost("blocked"), () => ternHost("waiting_input")]) {
    host();
    rmSync(join(fake, "calls"), { force: true });
    assert.equal(sendKeepingDraftWith(agentWith([filled("書きかけ")]), "t1", "本文"), false);
    assert.equal(sendNowKeepingDraftWith(agentWith([filled("書きかけ")]), "t1", "本文"), "blocked");
    assert.deepEqual(
      calls().filter((c) => c !== "hc get t1 --json" && c !== "tern agents --json"),
      [],
    );
  }
});

test("host によらず、書きかけが変わらなくなるまで待つ間に blocked になったら、退避のキーも本文も送らずに失敗する", () => {
  for (const host of ["herdr", "tern"] as const) {
    const toBlocked = () =>
      host === "herdr"
        ? writeFileSync(join(fake, "get-t1.json"), JSON.stringify({ address: "t1", state: "live", status: { state: "blocked" } }))
        : writeFileSync(join(fake, "agents.json"), JSON.stringify([{ pane: "t1", state: "waiting_input" }]));
    if (host === "herdr") hcHost("idle");
    else ternHost("idle");
    rmSync(join(fake, "calls"), { force: true });
    const agent = agentWith([filled("書きかけ")], (n) => {
      if (n === READS_UNTIL_LEFT_ALONE) toBlocked();
    });
    assert.equal(sendKeepingDraftWith(agent, "t1", "本文"), false, host);
    assert.equal(
      calls().some((c) => / (keys|send) /.test(c)),
      false,
      `${host}: ${calls().join(", ")}`,
    );
  }
});

test("待たない host（Tern）では、書きかけが変わらなくなるまで待ってから、退避のキー → 本文 → Enter の順に送る", () => {
  ternHost("idle");
  assert.equal(sendKeepingDraftWith(agentWith([filled("あ"), filled("あい"), filled("あい")]), "t1", "本文"), true);
  assert.deepEqual(calls(), [
    "tern agents --json",
    // 中身が変わった回は数え直す
    ...readsAndSleeps(1 + READS_UNTIL_LEFT_ALONE),
    "tern agents --json",
    "tern send t1 keys stash-key",
    ...TERN_SENT,
  ]);
});

test("待たない host（Tern）では、退避が既にある・入力欄が見えないときも、変わらなくなるまで待ってから退避せずに送る", () => {
  for (const states of [[stashed("候補"), stashed("あ"), stashed("あ")], [UNREADABLE]]) {
    ternHost("idle");
    rmSync(join(fake, "calls"), { force: true });
    assert.equal(sendKeepingDraftWith(agentWith(states), "t1", "本文"), true);
    const reads = states.length === 1 ? READS_UNTIL_LEFT_ALONE : 1 + READS_UNTIL_LEFT_ALONE;
    assert.deepEqual(calls(), ["tern agents --json", ...readsAndSleeps(reads), "tern agents --json", ...TERN_SENT], JSON.stringify(states));
  }
});

test("待たない host（Tern）でも、入力欄が空ならすぐ送り、待つ間に空になれば退避せずに送る", () => {
  ternHost("idle");
  assert.equal(sendKeepingDraftWith(agentWith([EMPTY]), "t1", "本文"), true);
  assert.deepEqual(calls(), ["tern agents --json", "read t1", ...TERN_SENT]);
  rmSync(join(fake, "calls"));
  assert.equal(sendKeepingDraftWith(agentWith([filled("あ"), EMPTY]), "t1", "本文"), true);
  assert.deepEqual(calls(), ["tern agents --json", ...readsAndSleeps(2), ...TERN_SENT]);
});

test("待たない host（Tern）でも、入力欄が変わり続けたら DRAFT_GIVE_UP_SEC 秒で待つのをやめ、退避せずに送る", () => {
  ternHost("idle");
  const changing = Array.from({ length: DRAFT_GIVE_UP_SEC }, (_, i) => filled(`打ち続けている ${i}`));
  assert.equal(sendKeepingDraftWith(agentWith(changing), "t1", "本文"), true);
  assert.deepEqual(calls(), ["tern agents --json", ...readsAndSleeps(DRAFT_GIVE_UP_SEC / DRAFT_POLL_SEC + 1), ...TERN_SENT]);
});

test("待つ host（hc）では、退避が既にある・入力欄が見えないときは待たずに host の送信に任せる（いまの送り方のまま）", () => {
  for (const state of [stashed("書きかけ"), UNREADABLE, EMPTY]) {
    hcHost("idle");
    rmSync(join(fake, "calls"), { force: true });
    assert.equal(sendKeepingDraftWith(agentWith([state]), "t1", "本文", 30), true);
    assert.deepEqual(calls(), ["hc get t1 --json", "read t1", "hc send --wait --timeout 30 t1 本文"], state.kind);
  }
  rmSync(join(fake, "calls"));
  assert.equal(sendKeepingDraftWith(agentWith([filled("書きかけ")]), "t1", "本文"), true);
  assert.deepEqual(calls(), ["hc get t1 --json", ...readsAndSleeps(READS_UNTIL_LEFT_ALONE), "hc get t1 --json", "hc keys t1 stash-key", "hc send t1 本文"]);
});

test("一覧の回答欄から送る sendNowKeepingDraftWith は、待たない host（Tern）でも待たずに退避のキー → 本文 → Enter", () => {
  ternHost("idle");
  assert.equal(sendNowKeepingDraftWith(agentWith([filled("書きかけ")]), "t1", "本文"), "sent");
  assert.deepEqual(calls(), ["tern agents --json", "read t1", "tern send t1 keys stash-key", ...TERN_SENT]);
});

// 2 回とも退避の印つきで、印の下の入力欄の中身どうしを比べる
test("draftBeforeStopWith は退避した後の入力欄が変わらなければ戻し、変わっていれば（人が打ち始めた）戻さない", () => {
  hcHost("idle");
  const waited = Array.from({ length: READS_UNTIL_LEFT_ALONE }, () => filled("書きかけ"));
  assert.equal(draftBeforeStopWith(agentWith([...waited, stashed("候補"), stashed("候補"), filled("書きかけ")]), "t1"), "draft-restored");
  assert.equal(calls().filter((c) => c === "hc keys t1 stash-key").length, 2);
  rmSync(join(fake, "calls"));
  assert.equal(draftBeforeStopWith(agentWith([...waited, stashed("候補"), stashed("あ")]), "t1"), "draft-stashed");
  assert.equal(calls().filter((c) => c === "hc keys t1 stash-key").length, 1);
  rmSync(join(fake, "calls"));
  // 押しても入力欄が変わらなければ候補だった
  assert.equal(draftBeforeStopWith(agentWith([filled("候補")]), "t1"), "suggestion");
  assert.equal(calls().filter((c) => c === "hc keys t1 stash-key").length, 1);
});

// 以下は登録の先頭の agent の実装（Claude Code）を通した sendNowKeepingDraft。偽の hc の read が画面を出す

// claude の画面。入力欄は「❯」と NBSP の後ろに本文を置き、罫線で挟む。上の会話にも「❯」で始まる user の入力を置く
function screen(box: string, above = ""): string {
  const rule = "────────────────────";
  return `❯ 前に送った入力\n⏺ 応答\n${above}\n${rule}\n❯\u00a0${box}\n${rule}\n  ⏵⏵ auto mode on`;
}
// coordinator の agent が t1 で動き、状態が state（省けば状態が無い）、画面が text の形にする
function coordinator(text: string, state?: string): void {
  hcHost(state);
  writeFileSync(join(fake, "screen"), `${text}\n`);
}

test("sendNowKeepingDraft は許可の確認で止まった相手に、キーも本文も送らずに blocked を返す", () => {
  coordinator(screen("書きかけ"), "blocked");
  assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "blocked");
  assert.deepEqual(calls(), ["hc get t1 --json"]);
});

test("sendNowKeepingDraft は入力欄に書きかけか候補があれば、待たずに退避のキーを 1 回押してから送る", () => {
  coordinator(screen("書きかけ"), "idle");
  assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "sent");
  assert.deepEqual(calls(), ["hc get t1 --json", "hc read t1 --lines 0", "hc keys t1 ctrl+s", "hc send t1 t001 は A"]);
});

test("sendNowKeepingDraft は退避が既にある・入力欄が空・入力欄が見えないときは押さずに送る", () => {
  for (const text of [screen("書きかけ", "   1 new message · draft stashed"), screen(""), screen("Press up to edit queued messages"), "❯ 入力中\nまだ罫線が無い"]) {
    rmSync(join(fake, "calls"), { force: true });
    coordinator(text);
    assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "sent", text);
    assert.deepEqual(calls(), ["hc get t1 --json", "hc read t1 --lines 0", "hc send t1 t001 は A"], text);
  }
});

test("sendNowKeepingDraft は hc の状態・画面・キー・送信のどれかが失敗したら failed を返し、その後の hc を呼ばない", () => {
  const steps = ["hc get t1 --json", "hc read t1 --lines 0", "hc keys t1 ctrl+s", "hc send t1 t001 は A"];
  for (const [failure, called] of [
    ["get-error", 1],
    ["read-error", 2],
    ["keys-error", 3],
    ["send-error", 4],
  ] as const) {
    rmSync(join(fake, "calls"), { force: true });
    coordinator(screen("書きかけ"));
    writeFileSync(join(fake, failure), "");
    assert.equal(sendNowKeepingDraft("t1", "t001 は A"), "failed", failure);
    assert.deepEqual(calls(), steps.slice(0, called), failure);
    rmSync(join(fake, failure));
  }
});

// 無くなったブロックに送るときなど。入力欄が見えないときのように DRAFT_WAIT_SEC 秒待たずに失敗する
test("画面を host から読めなければ、待たない host でも待たずに、本文もキーも送らずに失敗する", () => {
  ternHost("idle");
  assert.equal(sendKeepingDraftWith(agentWith([READ_FAILED]), "t1", "本文"), false);
  assert.deepEqual(calls(), ["tern agents --json", "read t1"]);
  rmSync(join(fake, "calls"));
  assert.equal(sendNowKeepingDraftWith(agentWith([READ_FAILED]), "t1", "本文"), "failed");
  assert.deepEqual(calls(), ["tern agents --json", "read t1"]);
  rmSync(join(fake, "calls"));
  hcHost("idle");
  assert.equal(sendKeepingDraftWith(agentWith([READ_FAILED]), "t1", "本文"), false);
  assert.deepEqual(calls(), ["hc get t1 --json", "read t1"]);
});

test("draftBeforeStopWith は待つ間・押した後に画面を読めなければ failed、最初に読めなければ clear", () => {
  hcHost("idle");
  assert.equal(draftBeforeStopWith(agentWith([READ_FAILED]), "t1"), "clear");
  assert.equal(draftBeforeStopWith(agentWith([filled("書きかけ"), READ_FAILED]), "t1"), "failed");
  rmSync(join(fake, "calls"));
  const waited = Array.from({ length: READS_UNTIL_LEFT_ALONE }, () => filled("書きかけ"));
  assert.equal(draftBeforeStopWith(agentWith([...waited, READ_FAILED]), "t1"), "failed");
  assert.equal(calls().filter((c) => c === "hc keys t1 stash-key").length, 1);
  // 退避の印があれば、入力欄が見えなくても止めない
  assert.equal(draftBeforeStopWith(agentWith([{ kind: "stashed", box: null }]), "t1"), "stashed");
});
