#!/usr/bin/env node
// project の thread の一覧を、terminal（rex の pane など）の中で動く画面として出す。herdr-app の mod の project-threads の一覧の代わり。
//
// usage: node main.mjs <project のフォルダ>
//        node main.mjs --measure-load [--concurrency N] <project のフォルダ>   初回の読み込みの時間を測って JSON で出す（画面は出さない）
//
// terminal の状態は `hc events --json` を子のプロセスとして 1 本流して受ける（周期的な hc ls はしない）。hc には書き込まない。
// threads/ のファイルは変わったものだけ読む（lib/thread-files.mjs）。回答欄の答えは、一覧の mod と同じく coordinator の
// bin/answer（project.json の coordinator.bin）で送る

import React, { useEffect, useState } from "react";
import { render, Box, Text, useInput, usePaste, useCursor, useWindowSize, useApp } from "ink";
import { spawn, execFile } from "node:child_process";
import { watch } from "node:fs";
import * as fs from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { unreadThreadIds, umbrellaLabel } from "../project-threads/state.js";
import { ThreadFiles } from "./lib/thread-files.mjs";
import { applyHcMessage, readTriggers } from "./lib/hc-terminals.mjs";
import { Screen } from "./lib/screen.mjs";

// bin/answer の待ちの上限（一覧の mod と同じ。hc send は coordinator の入力欄に人の書きかけがあると最大 60 秒待つ）
const ANSWER_TIMEOUT_MS = 150000;
// 取りこぼしに備えた見比べ（stat だけ。変わったファイルだけ開く）と、経過時間の表示を進める間隔
const SWEEP_MS = 30000;
// hc events が終わったときにつなぎ直すまでの待ち
const HC_RETRY_MS = 2000;

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write("usage: node main.mjs <project のフォルダ>\n       node main.mjs --measure-load [--concurrency N] <project のフォルダ>\n");
  process.exit(1);
}

class App {
  constructor(project) {
    this.project = project;
    this.screen = new Screen({ project });
    this.files = new ThreadFiles(project, { onChange: () => this.dataChanged() });
    this.table = new Map();
    this.listeners = new Set();
    this.pending = false;
    this.unreadTimer = null;
    this.projectStamp = null;
    this.hc = null;
    this.closed = false;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // 描き直しを次の tick にまとめる（ファイルを 1 つ読むたび・hc の 1 行ごとに描かない）
  emit() {
    if (this.pending) return;
    this.pending = true;
    setImmediate(() => {
      this.pending = false;
      for (const fn of this.listeners) fn();
    });
  }

  dataChanged() {
    this.screen.setData({ threads: this.files.threads() });
    const errors = this.files.errors();
    this.screen.errors.files = errors.length ? `読めないファイルがあります: ${errors[0]}` : "";
    this.checkUnread();
    this.emit();
  }

  // 動いている thread の terminal のうち thread.json をまだ読めていないもの。bin/start は terminal を起動してから thread.json を
  // 書くので、1 秒おきに読み直す（一覧の mod の unreadThreadIds と同じ）
  checkUnread() {
    if (this.unreadTimer !== null) return;
    const ids = unreadThreadIds(this.project, this.screen.terminals, this.screen.threads);
    if (!ids.length) return;
    this.unreadTimer = setTimeout(async () => {
      this.unreadTimer = null;
      await Promise.all(ids.map((id) => this.files.refresh(id).catch(() => {})));
      this.checkUnread();
    }, 1000);
  }

  async start() {
    this.startHc();
    this.startWatch();
    await this.readProject();
    try {
      await this.files.loadAll();
    } catch (e) {
      this.screen.errors.load = `threads/ を読めません: ${e.message}`;
    }
    this.screen.loading = false;
    this.dataChanged();
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_MS);
  }

  async sweep() {
    try {
      await this.files.sweep();
      this.screen.errors.load = "";
    } catch (e) {
      this.screen.errors.load = `threads/ を読めません: ${e.message}`;
    }
    await this.readProject();
    this.emit();
  }

  // project.json の umbrella と coordinator.bin（回答欄の送り先）。stat が変わったときだけ読む
  async readProject() {
    const file = `${this.project}/project.json`;
    try {
      const st = await fs.stat(file);
      const stamp = `${st.mtimeMs}:${st.size}`;
      if (stamp === this.projectStamp) return;
      const config = JSON.parse(await fs.readFile(file, "utf8"));
      this.projectStamp = stamp;
      this.screen.umbrella = umbrellaLabel(config);
      this.screen.bin = typeof config?.coordinator?.bin === "string" ? config.coordinator.bin : null;
      this.screen.errors.project = "";
    } catch (e) {
      this.screen.errors.project = `project.json を読めません: ${e.message}`;
    }
    this.emit();
  }

  startHc() {
    if (this.closed) return;
    const child = spawn("hc", ["events", "--json"], { stdio: ["ignore", "pipe", "pipe"] });
    this.hc = child;
    let lastError = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (s) => {
      lastError = s.trim().split("\n").pop() || lastError;
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const prev = this.table;
      const { table, changed } = applyHcMessage(prev, msg, this.project);
      if (this.screen.errors.hc) {
        this.screen.errors.hc = "";
        this.emit();
      }
      if (!changed) return;
      this.table = table;
      this.screen.setData({ terminals: [...table.values()] });
      for (const { id } of readTriggers(prev, table, this.project)) this.files.refresh(id).catch(() => {});
      this.checkUnread();
      this.emit();
    });
    child.on("error", (e) => {
      lastError = e.message;
    });
    child.on("close", (code) => {
      if (this.closed) return;
      this.screen.errors.hc = `hc events が終わりました（${lastError || `終了コード ${code}`}）。thread の状態が古いままです。${HC_RETRY_MS / 1000} 秒後につなぎ直します`;
      this.emit();
      setTimeout(() => this.startHc(), HC_RETRY_MS);
    });
  }

  // threads/ の監視。macOS の fs.watch（recursive）は FSEvents を使い、ファイルを開いて見張らない
  startWatch() {
    try {
      const watcher = watch(`${this.project}/threads`, { recursive: true }, (_event, filename) => {
        this.files.handleWatch(filename).catch(() => {});
      });
      watcher.on("error", (e) => {
        this.screen.errors.watch = `threads/ を監視できません（${SWEEP_MS / 1000} 秒ごとの見比べで追いつきます）: ${e.message}`;
        this.emit();
      });
    } catch (e) {
      this.screen.errors.watch = `threads/ を監視できません（${SWEEP_MS / 1000} 秒ごとの見比べで追いつきます）: ${e.message}`;
    }
  }

  handle(action, exit) {
    if (action === null || action === undefined) return;
    if (action.type === "quit") {
      this.close();
      exit();
      return;
    }
    if (action.type === "send") {
      execFile("bash", [`${action.bin}/answer`, this.project, action.id, action.line], { timeout: ANSWER_TIMEOUT_MS }, (err, _stdout, stderr) => {
        const result = err === null
          ? { ok: true }
          : { ok: false, error: String(stderr).trim() || (err.killed ? "bin/answer が時間切れで止められました" : `bin/answer が終了コード ${err.code} で終わりました`) };
        this.screen.sendFinished(action, result);
        this.emit();
      });
    }
  }

  close() {
    this.closed = true;
    this.hc?.kill();
    clearInterval(this.sweepTimer);
  }
}

const h = React.createElement;

function View({ app }) {
  const [, setTick] = useState(0);
  useEffect(() => app.subscribe(() => setTick((n) => n + 1)), [app]);
  const { columns, rows } = useWindowSize();
  const { exit } = useApp();
  const { setCursorPosition } = useCursor();
  useInput((input, key) => {
    app.handle(app.screen.key(input, key), exit);
    app.emit();
  });
  usePaste((text) => {
    app.screen.paste(text);
    app.emit();
  });
  const { lines, cursor } = app.screen.render(columns, rows);
  setCursorPosition(cursor);
  return h(Box, { flexDirection: "column", width: columns, height: rows },
    lines.map((line, i) => h(Text, { key: i, wrap: "truncate-end" }, line === "" ? " " : line)));
}

async function measureLoad(project, concurrency) {
  const files = new ThreadFiles(project);
  const started = performance.now();
  await files.loadAll({ concurrency });
  const ms = performance.now() - started;
  const threads = files.threads();
  process.stdout.write(`${JSON.stringify({ project, concurrency, threads: threads.length, opened: files.opened, ms: Math.round(ms) })}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  const measure = args[0] === "--measure-load";
  if (measure) args.shift();
  let concurrency = 4;
  if (args[0] === "--concurrency") {
    concurrency = Number(args[1]);
    args.splice(0, 2);
  }
  if (args.length !== 1) usage();
  const project = path.resolve(args[0]);
  try {
    await fs.stat(`${project}/project.json`);
  } catch {
    usage(`${project}/project.json がありません（project のフォルダを渡してください）`);
  }
  if (measure) return measureLoad(project, concurrency);
  const app = new App(project);
  const ink = render(h(View, { app }), { alternateScreen: true, kittyKeyboard: { mode: "auto" } });
  app.start();
  await ink.waitUntilExit();
  app.close();
  process.exit(0);
}

main();
