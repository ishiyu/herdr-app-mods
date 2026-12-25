// 一覧の画面（Screen）と、中核の pj とのやり取り。一覧と thread の状態は `pj ls --json --watch` を子のプロセスとして 1 本流して受け
// （変わったときだけ 1 行届く）、thread の画面は `pj attach`（開く）・`pj hide`（隠す）、回答欄の答えは `pj answer` で扱う。hc・Herdr・Tern と thread の
// ファイル・project.json には直接触らない。Ink には触らない（端末を子に渡す suspendTerminal は main.ts から受け取る）ので、
// node のテストから偽の pj で動かせる

import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Screen, type Action, type SendResult } from "./screen.ts";

// main.ts が Ink の useApp() から渡すもの
export type Controls = { exit: () => void; suspendTerminal: (run: () => Promise<void>) => Promise<void> };
type AttachResult = { ok: true } | { ok: false; error: string };

// TUI は repo の中から動く（state.js も中核の core/src/ から読む）。pj は PATH に無い
export const PJ = fileURLToPath(new URL("../../../core/src/bin/pj", import.meta.url));
// pj answer の待ちの上限（一覧の mod と同じ。hc send は coordinator の入力欄に人の書きかけがあると最大 60 秒待つ）
const ANSWER_TIMEOUT_MS = 150000;
// 経過時間の表示を進める間隔
const TICK_MS = 30000;
// pj ls --watch が終わったときにつなぎ直すまでの待ち
const RETRY_MS = 2000;

function lastLineOf(text: string): string {
  return String(text).trim().split("\n").pop() ?? "";
}

export class App {
  project: string;
  pj: string;
  retryMs: number;
  screen: Screen;
  listeners: Set<() => void>;
  pending: boolean;
  list: ChildProcess | null;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  tickTimer: ReturnType<typeof setInterval> | undefined;
  closed: boolean;

  // pj と retryMs はテストで差し替える
  constructor(project: string, { pj = PJ, retryMs = RETRY_MS }: { pj?: string; retryMs?: number } = {}) {
    this.project = project;
    this.pj = pj;
    this.retryMs = retryMs;
    this.screen = new Screen({ project });
    this.listeners = new Set();
    this.pending = false;
    this.list = null;
    this.retryTimer = undefined;
    this.tickTimer = undefined;
    this.closed = false;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // 描き直しを次の tick にまとめる
  emit(): void {
    if (this.pending) return;
    this.pending = true;
    setImmediate(() => {
      this.pending = false;
      for (const fn of this.listeners) fn();
    });
  }

  start(): void {
    this.startList();
    this.tickTimer = setInterval(() => this.emit(), TICK_MS);
  }

  // pj ls --watch の stderr の最後の 1 行を画面の上のエラーに出し、次の一覧の行を受けたら消す。終わったらつなぎ直す
  startList(): void {
    if (this.closed) return;
    const child = spawn(this.pj, ["ls", this.project, "--json", "--watch"], { stdio: ["ignore", "pipe", "pipe"] });
    this.list = child;
    let lastError = "";
    createInterface({ input: child.stdout }).on("line", (line) => {
      this.screen.setListing(JSON.parse(line));
      this.screen.errors.list = "";
      this.emit();
    });
    createInterface({ input: child.stderr }).on("line", (line) => {
      lastError = line;
      this.screen.errors.list = line;
      this.emit();
    });
    child.on("error", (e) => {
      lastError = e.message;
    });
    child.on("close", (code) => {
      if (this.closed) return;
      this.screen.errors.list = `pj ls が終わりました（${lastError || `終了コード ${code}`}）。thread の状態が古いままです。${this.retryMs / 1000} 秒後につなぎ直します`;
      this.emit();
      this.retryTimer = setTimeout(() => this.startList(), this.retryMs);
    });
  }

  // Screen が返した action を行う。suspendTerminal は Ink の useApp() のもの（端末を子のプロセスに渡し、戻ったら描き直す）
  async handle(action: Action | null, { exit, suspendTerminal }: Controls): Promise<void> {
    if (action === null || action === undefined) return;
    if (action.type === "quit") {
      this.close();
      exit();
      return;
    }
    if (action.type === "send") {
      execFile(this.pj, ["answer", this.project, action.id, action.line], { timeout: ANSWER_TIMEOUT_MS }, (err, _stdout, stderr) => {
        const result: SendResult = err === null
          ? { ok: true }
          : { ok: false, error: String(stderr).trim() || (err.killed ? "pj answer が時間切れで止められました" : `pj answer が終了コード ${err.code} で終わりました`) };
        this.screen.sendFinished(action, result);
        this.emit();
      });
      return;
    }
    if (action.type === "attach") {
      // suspendTerminal は渡した関数が終わるのを待ってから戻るので、この後では result は入っている
      let result!: AttachResult;
      await suspendTerminal(async () => {
        result = await this.attach(action.id);
      });
      if (!result.ok) this.screen.say(result.error);
      this.emit();
      return;
    }
    if (action.type === "hide") {
      const result = await this.hide(action.id);
      if (!result.ok) this.screen.say(result.error);
      this.emit();
    }
  }

  // thread の画面を隠す。画面を切り替えるだけですぐ終わるので、端末は渡さずに失敗の理由を出す stderr だけを受ける
  hide(id: string): Promise<AttachResult> {
    return new Promise((resolve) => {
      execFile(this.pj, ["hide", this.project, id], (err, _stdout, stderr) => {
        resolve(err === null ? { ok: true } : { ok: false, error: lastLineOf(stderr) || `pj hide が終了コード ${err.code} で終わりました` });
      });
    });
  }

  // thread の画面を開き、user が離れるまで待つ。stdin・stdout は端末をそのまま渡し、失敗の理由を出す stderr だけを受ける
  attach(id: string): Promise<AttachResult> {
    return new Promise((resolve) => {
      const child = spawn(this.pj, ["attach", this.project, id], { stdio: ["inherit", "inherit", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (s) => {
        stderr += s;
      });
      child.on("error", (e) => resolve({ ok: false, error: `pj attach を起動できません: ${e.message}` }));
      child.on("close", (code) => {
        resolve(code === 0 ? { ok: true } : { ok: false, error: lastLineOf(stderr) || `pj attach が終了コード ${code} で終わりました` });
      });
    });
  }

  close(): void {
    this.closed = true;
    this.list?.kill();
    clearTimeout(this.retryTimer);
    clearInterval(this.tickTimer);
  }
}
