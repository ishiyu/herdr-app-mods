#!/usr/bin/env node
// クラウドのセッション（claude.ai の自動実装など）の出来事を Cloudflare Workers（cloud-session-hub）から WebSocket で受け、
// この project が呼んだセッションの分だけを coordinator に 1 行で知らせる常駐。coordinator が 120 秒ごとに gh を見るループの代わり。
//
// open が coordinator の terminal の子として起動し、coordinator の claude の PID を渡す（bin/watch と同じ。理由はそちらの先頭）。
// その PID のプロセスが終わったら終わる。coordinator が止まっていた間の出来事は、次に開いたときに読み直して知らせる。
// 同じ project の常駐は 1 本にする。起動したら、前の常駐が動いていれば止めて、PID を project の cloud-watch.pid に書く。
// cloud-watch.pid が自分の PID でなくなった常駐は終わる。
//
// 拾う出来事: project の cloud-sessions.jsonl（自動実装を呼んだ fire-impl-routine.sh が 1 行ずつ足す）にあるセッションの出来事だけ。
// ほかの project や、人が claude.ai の画面から動かしたセッションの出来事は拾わない（Workers の一覧には残る）。
// 知らせる段は started・done・stopped・died・skipped・overdue-…（Workers のタイマー）。progress（タイマーの材料）、fired（coordinator が
// 自分で呼んだ）、merged・closed（bin/pr-watch が知らせる）は知らせない。拾った出来事は BATCH_SEC 秒まとめて bin/cloud-notice に渡す
// （1 回の送信が coordinator の 1 ターンになるため）。coordinator に送れなければ cloud-notice が残し、PING_SEC ごとに送り直させる。
//
// 取りこぼしを埋める: Workers は出来事に通し番号（seq）を振る。処理した seq を project の cloud-cursor に書き、つなぐたびに、
// WebSocket を開いてから（届いた出来事はいったん溜める）GET /v1/events?since=<seq> で抜けを読み、seq で並べて重なりを除く。
// 先に開くのは、読み直しと開くまでの間に書かれた出来事を落とさないため。cloud-cursor が無い（初めての起動）ときは、
// GET /v1/state の last_seq から始めて過去を流さない。拾った出来事を知らせに渡すまでは cloud-cursor を進めないので、
// まとめている途中で止まっても、次の起動で読み直す。
// Mac の sleep などで切れたことは、PING_SEC ごとに送る ping に PONG_WAIT_SEC 秒 pong が来ないことで気付き、つなぎ直す。
// pong は Workers の Durable Object の自動応答が返す。Node の組み込みの WebSocket はプロトコルの ping フレームを送れないので、
// テキストで送る。つなぎ直しは 1 秒から倍々で最大 BACKOFF_MAX_SEC 秒まで待つ。
//
// 設定は ~/.config/cloud-session-hub/config の URL= の行、トークンは Keychain のサービス名 cloud-session-hub（_lib.sh の
// cloud_hub_url と同じ）。npm の依存は持たない（Node 22 の組み込みの WebSocket と fetch だけ）。
//
// usage: cloud-watch.mjs <project のフォルダ> <coordinator の PID>
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [PROJECT_ARG, PID_ARG, ...EXTRA] = process.argv.slice(2);
if (!PROJECT_ARG || !/^[0-9]+$/.test(PID_ARG ?? "") || EXTRA.length > 0 || !existsSync(join(PROJECT_ARG, "project.json"))) {
  console.error("usage: cloud-watch.mjs <project のフォルダ> <coordinator の PID>");
  process.exit(1);
}
const PROJECT_DIR = resolve(PROJECT_ARG);
const COORDINATOR_PID = Number(PID_ARG);
const BIN = dirname(fileURLToPath(import.meta.url));
const CONFIG = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "cloud-session-hub", "config");
const KEYCHAIN = "cloud-session-hub";
const PID_FILE = join(PROJECT_DIR, "cloud-watch.pid");
const CURSOR_FILE = join(PROJECT_DIR, "cloud-cursor");
const SESSIONS_FILE = join(PROJECT_DIR, "cloud-sessions.jsonl");
const PENDING_FILE = join(PROJECT_DIR, "cloud-notice-pending");

// ping の間隔と、pong を待つ上限（秒）。60 秒ごとの ping は 1 本で 1 日 1,440 要求で、Workers Free の 1 日 10 万に収まる
const PING_SEC = 60;
const PONG_WAIT_SEC = 10;
// つながるのを待つ上限（秒）。Workers が応答しないまま接続が開かない（sleep から戻った直後など）ときに、待ち続けない
const CONNECT_WAIT_SEC = 15;
const BACKOFF_MAX_SEC = 60;
// 拾った出来事をまとめる秒数
const BATCH_SEC = 3;
// coordinator と cloud-watch.pid を確かめる間隔（秒）。どちらもプロセスを起動せずに確かめる
const OWNER_CHECK_SEC = 5;
// GET /v1/events が 1 回で返す上限（Workers の API）。これだけ返ったら続きを読む
const PAGE = 500;
// 1 回の知らせに載せる件数の上限。超えたら件数と最後の分だけを載せる
const NOTE_MAX = 10;
const HTTP_TIMEOUT_MS = 15000;

const log = (msg) => console.error(`${new Date().toLocaleTimeString("ja-JP", { hour12: false })} ${msg}`);

function readConfigUrl() {
  if (!existsSync(CONFIG)) return "";
  let url = "";
  for (const line of readFileSync(CONFIG, "utf8").split("\n")) {
    if (line.startsWith("URL=")) url = line.slice(4).trim();
  }
  return url.replace(/\/$/, "");
}

const BASE = readConfigUrl();
if (!BASE) {
  console.error(`Workers の設定（${CONFIG} の URL= の行）が無いので、クラウドのセッションの知らせの常駐を起動しません`);
  process.exit(1);
}
let TOKEN = "";
try {
  TOKEN = execFileSync("security", ["find-generic-password", "-s", KEYCHAIN, "-w"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch {
  // 下で知らせる
}
if (!TOKEN) {
  console.error(`Keychain から Workers の手元用のトークン（サービス名 ${KEYCHAIN}）を読めないので、クラウドのセッションの知らせの常駐を起動しません`);
  process.exit(1);
}
const AUTH = { Authorization: `Bearer ${TOKEN}` };

// --- 1 本にする

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // 別のユーザーのプロセス（PID が使い回された）でも、生きてはいる
    return e.code === "EPERM";
  }
};
const readPid = () => {
  try {
    return Number(readFileSync(PID_FILE, "utf8").trim()) || 0;
  } catch {
    return 0;
  }
};

// 同じ project の前の常駐が動いていれば止める。cloud-watch.pid の PID はほかのプロセスに使い回されることがあるので、
// ps で同じ project の常駐と確かめてから止める。hc の子の常駐は自分のプロセスグループの先頭なので、グループごと止め、
// 動いている cloud-notice も残さない。先頭でなければ常駐だけを止める
function replacePrevious() {
  const previous = readPid();
  if (previous && previous !== process.pid && alive(previous)) {
    let command = "";
    try {
      command = execFileSync("ps", ["-o", "command=", "-p", String(previous)], { encoding: "utf8" });
    } catch {
      // 確かめる間に終わった
    }
    if (command.includes(`/cloud-watch.mjs ${PROJECT_ARG} `)) {
      try {
        process.kill(-previous);
      } catch {
        try {
          process.kill(previous);
        } catch {
          // 自分で終わっていれば、止める目的は果たしている
        }
      }
    }
  }
  writeFileSync(PID_FILE, `${process.pid}\n`);
}

// --- 処理した seq と拾った出来事

function writeAtomic(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}
function readCursor() {
  try {
    const n = Number(readFileSync(CURSOR_FILE, "utf8").trim());
    return Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

// Workers は session の頭の cse_ を session_ に付け替えて持つ。記録の側も同じ形にそろえて比べる
const normalizeSession = (s) => String(s ?? "").replace(/^cse_/, "session_");

// cloud-sessions.jsonl のセッションの id の集合。出来事を処理するたびに読む（数十行。fire-impl-routine.sh が足した行をすぐ使う）
function ownSessions() {
  const set = new Set();
  let text = "";
  try {
    text = readFileSync(SESSIONS_FILE, "utf8");
  } catch {
    return set;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line).session;
      if (s) set.add(normalizeSession(s));
    } catch {
      log(`${SESSIONS_FILE} の読めない行を飛ばしました: ${line.slice(0, 120)}`);
    }
  }
  return set;
}

const KIND = { impl: "実装", qa: "QA" };
const SKIP_REASON = {
  wait: "着手できる状態の issue でなかった",
  tools: "セッションに必要な道具が無かった",
  error: "gh などが失敗した",
};

// 出来事 1 件の知らせの文。知らせない段は null
function noteOf(ev) {
  const who = `${KIND[ev.kind] ?? ev.kind} #${ev.issue}（${ev.repo}）`;
  const pr = ev.pr ? `PR #${ev.pr}` : "";
  const page = ev.session ? `https://claude.ai/code/${ev.session}` : "claude.ai のセッションの画面";
  switch (ev.stage) {
    case "started":
      return `${who}のセッションが着手した`;
    case "done":
      return pr ? `${who}の draft ${pr} ができて終わった` : `${who}のセッションが終わった（PR の番号の知らせは無い）`;
    case "stopped":
      if (ev.code === "start-failed") return `${who}のセッションが着手の途中で止まった（ログは ${page}）`;
      return `${who}は implflow が止めた（理由は issue のコメントにある${pr ? `。${pr}` : ""}）`;
    case "died":
      return `${who}のセッションが結果を書かずに終わった（ログは ${page}）`;
    case "skipped":
      return `${who}にセッションが着手しなかった（${SKIP_REASON[ev.code] ?? "理由の知らせは無い"}）`;
    case "overdue-no-start":
      return `${who}は呼んでから着手の知らせが来ない（${page} か、issue のラベルを gh で確かめる）`;
    case "overdue-no-heartbeat":
      return `${who}は途中経過の知らせが途絶えた（${page} か、issue のラベルを gh で確かめる）`;
    case "overdue-max-run":
      return `${who}は着手から長くたっても終わらない（${page} か、issue のラベルを gh で確かめる）`;
    default:
      if (String(ev.stage).startsWith("overdue-")) {
        return `${who}の知らせが期限を過ぎた（${ev.stage}。${page} か、issue のラベルを gh で確かめる）`;
      }
      return null;
  }
}

let cursor = 0; // 処理した最後の seq
let committed = 0; // cloud-cursor に書いた seq
let batch = []; // 知らせに渡していない文
let batchTimer = null;
let notifying = false; // cloud-notice が動いている
let notifyUpTo = 0; // 動いている cloud-notice に渡した文の、最後の出来事の seq

function commit(seq) {
  if (seq === committed) return;
  writeAtomic(CURSOR_FILE, `${seq}\n`);
  committed = seq;
}

// 出来事を seq の順に処理する。処理済みの seq は飛ばす
function ingest(events) {
  const own = ownSessions();
  for (const ev of [...events].sort((a, b) => a.seq - b.seq)) {
    if (!(ev.seq > cursor)) continue;
    cursor = ev.seq;
    if (!own.has(normalizeSession(ev.session))) continue;
    const note = noteOf(ev);
    if (note) batch.push(note);
  }
  // 拾ったものが無ければすぐ進める。あれば知らせに渡すまで進めない
  if (batch.length === 0 && !notifying) commit(cursor);
  else if (batch.length > 0 && !batchTimer) batchTimer = setTimeout(flush, BATCH_SEC * 1000);
}

// まとめた文を cloud-notice に渡す。cloud-notice は送れなければ自分で残すので、終わったら（送れても残しても）cloud-cursor を進める。
// cloud-notice が動いている間は次を渡さない（書きかけを待つと数十秒かかる。残す・送り直すが重ならないように）
function flush() {
  batchTimer = null;
  if (notifying || batch.length === 0) return;
  let notes = batch;
  batch = [];
  if (notes.length > NOTE_MAX) {
    notes = [`知らせが ${notes.length} 件たまっていたので最後の ${NOTE_MAX} 件を伝える`, ...notes.slice(-NOTE_MAX)];
  }
  runNotice(notes, cursor);
}

function runNotice(notes, upTo) {
  notifying = true;
  notifyUpTo = upTo;
  const child = spawn(join(BIN, "cloud-notice"), [PROJECT_DIR, ...notes], { stdio: ["ignore", "ignore", "inherit"] });
  const done = (code) => {
    notifying = false;
    if (code === 0 || code === 1) {
      commit(Math.max(committed, notifyUpTo));
    } else {
      // 残すこともできなかった。cloud-cursor を進めず、文を戻して次の機会に渡す
      log(`cloud-notice が失敗しました（${code}）。${PING_SEC} 秒後に渡し直します`);
      batch = [...notes, ...batch];
      if (!batchTimer) batchTimer = setTimeout(flush, PING_SEC * 1000);
      return;
    }
    if (batch.length > 0) {
      if (!batchTimer) batchTimer = setTimeout(flush, BATCH_SEC * 1000);
    } else {
      commit(cursor);
    }
  };
  child.on("error", (e) => {
    log(`cloud-notice を起動できません: ${e.message}`);
    done(-1);
  });
  child.on("exit", (code) => done(code));
}

// 残っている知らせ（coordinator に送れなかった分）を送り直させる
function retryPending() {
  if (notifying || batch.length > 0 || !existsSync(PENDING_FILE)) return;
  runNotice([], committed);
}

// --- Workers との接続

async function getJson(path) {
  const r = await fetch(`${BASE}${path}`, { headers: AUTH, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  if (r.status !== 200) throw new Error(`GET ${path} が ${r.status} を返しました: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// 抜けを読む。読み終えるまで WebSocket で届いた出来事は buffered に溜め、最後に合わせて処理する
async function catchUp() {
  for (;;) {
    const { events } = await getJson(`/v1/events?since=${cursor}`);
    if (events.length > 0) log(`seq ${cursor} より後の出来事を ${events.length} 件読み直しました`);
    ingest(events);
    if (events.length < PAGE) return;
  }
}

let generation = 0; // 今の接続の番号。古い接続の出来事・タイマーを無視する
let ws = null;
let live = false; // 抜けを読み終え、届いた出来事をそのまま処理してよい
let catching = false;
let buffered = [];
let backoff = 1;
let pongTimer = null;
let reconnectTimer = null;

function drop(reason) {
  generation += 1;
  live = false;
  catching = false;
  buffered = [];
  clearTimeout(pongTimer);
  pongTimer = null;
  if (ws) {
    try {
      ws.close();
    } catch {
      // つながる前・閉じかけ
    }
    ws = null;
  }
  if (reconnectTimer) return;
  log(`${reason}。${backoff} 秒後につなぎ直します`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, backoff * 1000);
  backoff = Math.min(backoff * 2, BACKOFF_MAX_SEC);
}

async function runCatchUp(gen) {
  catching = true;
  live = false;
  try {
    if (readCursor() === null && committed === 0 && cursor === 0) {
      // 初めての起動。過去を流さない
      const { last_seq: last } = await getJson("/v1/state");
      if (gen !== generation) return;
      cursor = Number(last) || 0;
      commit(cursor);
      log(`初めての起動なので、seq ${cursor} より後の出来事から知らせます`);
    } else {
      await catchUp();
    }
    if (gen !== generation) return;
    const pending = buffered;
    buffered = [];
    ingest(pending);
    catching = false;
    live = true;
  } catch (e) {
    if (gen === generation) drop(`抜けを読めませんでした（${e.message}）`);
  }
}

function onEvent(gen, ev) {
  if (gen !== generation) return;
  if (!live) {
    buffered.push(ev);
    return;
  }
  if (!(ev.seq > cursor)) return;
  if (ev.seq === cursor + 1) {
    ingest([ev]);
    return;
  }
  // 間が抜けた（届かなかった出来事がある）。抜けを読み直す
  buffered.push(ev);
  runCatchUp(gen);
}

function connect() {
  const gen = ++generation;
  const url = `${BASE.replace(/^http/, "ws")}/v1/stream`;
  let socket;
  try {
    socket = new WebSocket(url, { headers: AUTH });
  } catch (e) {
    drop(`WebSocket を開けませんでした（${e.message}）`);
    return;
  }
  ws = socket;
  const connectTimer = setTimeout(() => {
    if (gen === generation && socket.readyState === WebSocket.CONNECTING) drop(`${CONNECT_WAIT_SEC} 秒たってもつながりません`);
  }, CONNECT_WAIT_SEC * 1000);
  socket.addEventListener("open", () => {
    clearTimeout(connectTimer);
    if (gen !== generation) return;
    log(`${url} につながりました`);
    runCatchUp(gen).then(() => {
      if (gen === generation && live) backoff = 1;
    });
  });
  socket.addEventListener("message", (m) => {
    if (gen !== generation) return;
    if (m.data === "pong") {
      clearTimeout(pongTimer);
      pongTimer = null;
      return;
    }
    let msg;
    try {
      msg = JSON.parse(m.data);
    } catch {
      log(`読めない知らせを飛ばしました: ${String(m.data).slice(0, 120)}`);
      return;
    }
    if (msg.type === "event" && msg.event) onEvent(gen, msg.event);
  });
  socket.addEventListener("close", (e) => {
    clearTimeout(connectTimer);
    if (gen === generation) drop(`接続が切れました（${e.code}${e.reason ? ` ${e.reason}` : ""}）`);
  });
  socket.addEventListener("error", () => {
    // close が続いて届くので、そちらで扱う
  });
}

function ping() {
  retryPending();
  if (!ws || ws.readyState !== WebSocket.OPEN || pongTimer) return;
  const gen = generation;
  try {
    ws.send("ping");
  } catch {
    drop("ping を送れませんでした");
    return;
  }
  pongTimer = setTimeout(() => {
    if (gen === generation) drop(`ping に ${PONG_WAIT_SEC} 秒答えが無い`);
  }, PONG_WAIT_SEC * 1000);
}

// --- 起動

// terminal の題名を出す（bin/watch と同じ。名前の無い hc の子は、一覧で題名か program 名で出る）
process.stdout.write(`\x1b]0;${basename(PROJECT_DIR)}/見張り クラウドのセッションを知らせる\x07`);

replacePrevious();
const saved = readCursor();
if (saved !== null) {
  cursor = saved;
  committed = saved;
}
setInterval(() => {
  if (!alive(COORDINATOR_PID)) {
    log("coordinator が終わったので終わります");
    process.exit(0);
  }
  if (readPid() !== process.pid) {
    log("別の常駐に替わったので終わります");
    process.exit(0);
  }
}, OWNER_CHECK_SEC * 1000);
setInterval(ping, PING_SEC * 1000);
connect();
