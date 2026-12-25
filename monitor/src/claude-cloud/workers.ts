// 読む先が Workers（cloud-watch.conf の SOURCE=workers）のときの入力。クラウドのセッションの出来事を Cloudflare Workers
// （cloud-session-hub）から WebSocket で受ける。
//
// 拾う出来事: project の cloud-sessions.jsonl にあるセッションの出来事だけ。ほかの project や、人が claude.ai の画面から動かした
// セッションの出来事は拾わない（Workers の一覧には残る）。
// 知らせる段は started・done・stopped・died・skipped・overdue-…（Workers のタイマー）。progress（タイマーの材料）、fired（coordinator が
// 自分で呼んだ）、merged・closed（中核の bin/pr-watch が知らせる）は知らせない。拾った出来事は BATCH_SEC 秒まとめて cloud-notice に渡す
// （1 回の送信が coordinator の 1 ターンになるため）。coordinator に送れなければ cloud-notice が残し、PING_SEC ごとに送り直させる。
//
// 取りこぼしを埋める: Workers は出来事に通し番号（seq）を振る。処理した seq を project の cloud-cursor に書き、つなぐたびに、
// WebSocket を開いてから（届いた出来事はいったん溜める）GET /v1/events?since=<seq> で抜けを読み、seq で並べて重なりを除く。
// 先に開くのは、読み直しと開くまでの間に書かれた出来事を落とさないため。cloud-cursor が無い（初めての起動）ときは、
// GET /v1/state の last_seq から始めて過去を流さない。拾った出来事を知らせに渡すまでは cloud-cursor を進めないので、
// まとめている途中で止まっても、次の起動で読み直す。
// Mac の sleep などで切れたことは、PING_SEC ごとに送る ping に PONG_WAIT_SEC 秒 pong が来ないことで気付き、つなぎ直す。
// pong は Workers の Durable Object の自動応答が返す。組み込みの WebSocket（Node の API）はプロトコルの ping フレームを送れないので、
// テキストで送る。つなぎ直しは 1 秒から倍々で最大 BACKOFF_MAX_SEC 秒まで待つ。
//
// URL は ~/.config/cloud-session-hub/config の URL= の行、トークンは Keychain のサービス名 cloud-session-hub（読み方は
// cloud-watch-config.ts）。npm の依存は持たない（組み込みの WebSocket と fetch だけ）。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHILD_MAX_BUFFER, spawnFailure } from "../../../core/src/lib/monitor-api.ts";
import { CLOUD_HUB_KEYCHAIN, cloudHubConfigFile, cloudHubUrl } from "./cloud-watch-config.ts";
import { capNotes, log, readSessions, runCloudNotice, writeAtomic } from "./common.ts";

// ping の間隔と、pong を待つ上限（秒）。60 秒ごとの ping は 1 本で 1 日 1,440 要求で、Workers Free の 1 日 10 万に収まる
const PING_SEC = 60;
const PONG_WAIT_SEC = 10;
// つながるのを待つ上限（秒）。Workers が応答しないまま接続が開かない（sleep から戻った直後など）ときに、待ち続けない
const CONNECT_WAIT_SEC = 15;
const BACKOFF_MAX_SEC = 60;
// 拾った出来事をまとめる秒数
const BATCH_SEC = 3;
// GET /v1/events が 1 回で返す上限（Workers の API）。これだけ返ったら続きを読む
const PAGE = 500;
const HTTP_TIMEOUT_MS = 15000;

// Workers は session の頭の cse_ を session_ に付け替えて持つ。記録の側も同じ形にそろえて比べる
const normalizeSession = (s: unknown): string => String(s ?? "").replace(/^cse_/, "session_");

// 組み込みの WebSocket の第 2 引数の headers（Node と Bun が受け、Authorization が相手に届く）。tsconfig の既定の lib に入る
// DOM の WebSocket の型には無いので、型だけを合わせる
type WebSocketWithHeaders = new (url: string, init: { headers: Record<string, string> }) => WebSocket;

// Workers の出来事のうち読む欄（Workers の API の形を信じる）
type HubEvent = { seq: number; session?: string; kind?: string; issue?: number; repo?: string; stage?: string; code?: string; pr?: number };

const KIND: Record<string, string> = { impl: "実装", qa: "QA" };
const SKIP_REASON: Record<string, string> = {
  wait: "着手できる状態の issue でなかった",
  tools: "セッションに必要な道具が無かった",
  error: "gh などが失敗した",
};

// 出来事 1 件の知らせの文。知らせない段は null
function noteOf(ev: HubEvent): string | null {
  const who = `${KIND[String(ev.kind)] ?? ev.kind} #${ev.issue}（${ev.repo}）`;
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
      return `${who}にセッションが着手しなかった（${SKIP_REASON[String(ev.code)] ?? "理由の知らせは無い"}）`;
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

// 入力を用意し、始める関数を返す。URL・トークンが無ければ理由を出して null を返す（常駐は起動せず、動いている常駐も止めない）
export function prepareWorkers({ bin, projectDir }: { bin: string; projectDir: string }): (() => void) | null {
  const url = cloudHubUrl();
  if (url === null) {
    console.error(`Workers の設定（${cloudHubConfigFile()} の URL= の行）が無いので、クラウドのセッションの知らせの常駐を起動しません`);
    return null;
  }
  const BASE: string = url;
  const security = spawnSync("security", ["find-generic-password", "-s", CLOUD_HUB_KEYCHAIN, "-w"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: CHILD_MAX_BUFFER,
  });
  const failure = spawnFailure(security);
  const TOKEN = failure === null ? (security.stdout ?? "").trim() : "";
  if (!TOKEN) {
    console.error(
      `Keychain から Workers の手元用のトークン（サービス名 ${CLOUD_HUB_KEYCHAIN}）を読めないので、クラウドのセッションの知らせの常駐を起動しません${failure === null ? "" : `: ${failure}`}`,
    );
    return null;
  }
  const AUTH = { Authorization: `Bearer ${TOKEN}` };
  const CURSOR_FILE = join(projectDir, "cloud-cursor");
  const SESSIONS_FILE = join(projectDir, "cloud-sessions.jsonl");
  const PENDING_FILE = join(projectDir, "cloud-notice-pending");

  // --- 処理した seq と拾った出来事

  function readCursor(): number | null {
    try {
      const n = Number(readFileSync(CURSOR_FILE, "utf8").trim());
      return Number.isInteger(n) && n >= 0 ? n : null;
    } catch {
      return null;
    }
  }

  // cloud-sessions.jsonl のセッションの id の集合。出来事を処理するたびに読む（数十行。fire-impl-routine.sh が足した行をすぐ使う）
  const ownSessions = () => new Set(readSessions(SESSIONS_FILE).map((r) => normalizeSession(r.session)));

  let cursor = 0; // 処理した最後の seq
  let committed = 0; // cloud-cursor に書いた seq
  let batch: string[] = []; // 知らせに渡していない文
  let batchTimer: ReturnType<typeof setTimeout> | null = null;
  let notifying = false; // cloud-notice が動いている
  let notifyUpTo = 0; // 動いている cloud-notice に渡した文の、最後の出来事の seq

  function commit(seq: number): void {
    if (seq === committed) return;
    writeAtomic(CURSOR_FILE, `${seq}\n`);
    committed = seq;
  }

  // 出来事を seq の順に処理する。処理済みの seq は飛ばす
  function ingest(events: HubEvent[]): void {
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
  function flush(): void {
    batchTimer = null;
    if (notifying || batch.length === 0) return;
    const notes = capNotes(batch);
    batch = [];
    runNotice(notes, cursor);
  }

  function runNotice(notes: string[], upTo: number): void {
    notifying = true;
    notifyUpTo = upTo;
    runCloudNotice(bin, projectDir, notes).then((code) => {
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
    });
  }

  // 残っている知らせ（coordinator に送れなかった分）を送り直させる
  function retryPending(): void {
    if (notifying || batch.length > 0 || !existsSync(PENDING_FILE)) return;
    runNotice([], committed);
  }

  // --- Workers との接続

  // 応答の形は確かめない（Workers の API の形を信じる）
  async function getJson<T>(path: string): Promise<T> {
    const r = await fetch(`${BASE}${path}`, { headers: AUTH, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    if (r.status !== 200) throw new Error(`GET ${path} が ${r.status} を返しました: ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as T;
  }

  // 抜けを読む。読み終えるまで WebSocket で届いた出来事は buffered に溜め、最後に合わせて処理する
  async function catchUp(): Promise<void> {
    for (;;) {
      const { events } = await getJson<{ events: HubEvent[] }>(`/v1/events?since=${cursor}`);
      if (events.length > 0) log(`seq ${cursor} より後の出来事を ${events.length} 件読み直しました`);
      ingest(events);
      if (events.length < PAGE) return;
    }
  }

  let generation = 0; // 今の接続の番号。古い接続の出来事・タイマーを無視する
  let ws: WebSocket | null = null;
  let live = false; // 抜けを読み終え、届いた出来事をそのまま処理してよい
  let buffered: HubEvent[] = [];
  let backoff = 1;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  function drop(reason: string): void {
    generation += 1;
    live = false;
    buffered = [];
    clearTimeout(pongTimer);
    pongTimer = undefined;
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

  async function runCatchUp(gen: number): Promise<void> {
    live = false;
    try {
      if (readCursor() === null && committed === 0 && cursor === 0) {
        // 初めての起動。過去を流さない
        const { last_seq: last } = await getJson<{ last_seq: unknown }>("/v1/state");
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
      live = true;
    } catch (e) {
      if (gen === generation) drop(`抜けを読めませんでした（${(e as Error).message}）`);
    }
  }

  function onEvent(gen: number, ev: HubEvent): void {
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

  function connect(): void {
    const gen = ++generation;
    const url = `${BASE.replace(/^http/, "ws")}/v1/stream`;
    let socket: WebSocket;
    try {
      socket = new (WebSocket as unknown as WebSocketWithHeaders)(url, { headers: AUTH });
    } catch (e) {
      drop(`WebSocket を開けませんでした（${(e as Error).message}）`);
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
        pongTimer = undefined;
        return;
      }
      // Workers はオブジェクトの形でしか送らない。読めない JSON も、null・数・文字列・真偽値・配列のような形の違う値も、相手の
      // 不具合として同じに飛ばす（null の .type を読むと常駐ごと落ちるため、読む前に分ける）
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(m.data));
      } catch {
        parsed = undefined;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        log(`読めない知らせを飛ばしました: ${String(m.data).slice(0, 120)}`);
        return;
      }
      const msg: { type?: unknown; event?: HubEvent } = parsed;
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

  function ping(): void {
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

  return () => {
    const saved = readCursor();
    if (saved !== null) {
      cursor = saved;
      committed = saved;
    }
    setInterval(ping, PING_SEC * 1000);
    connect();
  };
}
