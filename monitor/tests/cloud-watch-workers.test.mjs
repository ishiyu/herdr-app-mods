// 読む先が workers の知らせの常駐（src/claude-cloud/cloud-watch.mjs）を、使い捨ての Workers の相手に繋いで通しで確かめる。相手は Bun.serve で
// 立てる（Bun 固有の API はテストの中だけで使う。tsconfig の対象外にするため .mjs にしている）。トークンは PATH の先頭に置いた
// 偽物の security が返し、手元の本物の Workers・Keychain・GitHub には繋がない
import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ENTRY = fileURLToPath(new URL("../src/claude-cloud/cloud-watch.mjs", import.meta.url));
const TOKEN = "local-token";
const LAST_SEQ = 5;

// what は文か、待ちきれなかったときに文を作る関数（常駐の stderr のように、待つ間に増えるものを載せるため）
async function waitFor(what, check, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`${typeof what === "function" ? what() : what} を待ちきれませんでした`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const readOrEmpty = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

test(
  "workers: Authorization を付けて繋ぎ、初めての起動は last_seq から始め、自分の project のセッションの出来事だけを cloud-notice に渡して cloud-cursor を進める。JSON の null などの形の違う知らせは飛ばして続ける",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "cloud-watch-workers-"));
    const project = join(root, "project");
    const config = join(root, "config");
    const fakeBin = join(root, "bin");
    mkdirSync(project);
    mkdirSync(join(config, "local-projects"), { recursive: true });
    mkdirSync(join(config, "cloud-session-hub"), { recursive: true });
    mkdirSync(fakeBin);
    // coordinator が無いので、cloud-notice は送れずに cloud-notice-pending に残す
    writeFileSync(join(project, "project.json"), "{}\n");
    // fire-impl-routine.sh が書く形。Workers は頭の cse_ を session_ に付け替えて持つ
    writeFileSync(
      join(project, "cloud-sessions.jsonl"),
      `${JSON.stringify({ session: "cse_own", kind: "impl", repo: "o/r", issue: 12, fired_at: new Date().toISOString() })}\n`,
    );
    writeFileSync(join(fakeBin, "security"), `#!/bin/sh\n[ "$*" = "find-generic-password -s cloud-session-hub -w" ] || exit 44\necho ${TOKEN}\n`);
    chmodSync(join(fakeBin, "security"), 0o755);

    const auths = [];
    const sockets = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        auths.push(`${url.pathname} ${req.headers.get("authorization")}`);
        if (url.pathname === "/v1/stream") {
          if (srv.upgrade(req)) return undefined;
          return new Response("upgrade に失敗", { status: 400 });
        }
        if (url.pathname === "/v1/state") return Response.json({ last_seq: LAST_SEQ });
        if (url.pathname === "/v1/events") return Response.json({ events: [] });
        return new Response("知らない道", { status: 404 });
      },
      websocket: {
        open(ws) {
          sockets.push(ws);
        },
        message(ws, message) {
          if (message === "ping") ws.send("pong");
        },
      },
    });
    writeFileSync(join(config, "local-projects", "cloud-watch.conf"), "SOURCE=workers\n");
    writeFileSync(join(config, "cloud-session-hub", "config"), `URL=http://127.0.0.1:${server.port}/\n`);

    let stderr = "";
    const child = spawn(ENTRY, [project, String(process.pid)], {
      env: { ...process.env, XDG_CONFIG_HOME: config, PATH: `${fakeBin}:${process.env.PATH}` },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
    const cursor = join(project, "cloud-cursor");
    const pending = join(project, "cloud-notice-pending");
    let failed = false;
    try {
      await waitFor(() => `WebSocket の接続（常駐の stderr: ${stderr}）`, () => sockets.length > 0);
      // (a) どの要求にもトークンが届く
      assert.ok(auths.includes(`/v1/stream Bearer ${TOKEN}`), `WebSocket の接続の Authorization: ${auths.join(" / ")}`);
      // (b) 初めての起動は last_seq から始める
      await waitFor("初めての起動の cloud-cursor", () => readOrEmpty(cursor) === `${LAST_SEQ}\n`);
      assert.ok(auths.includes(`/v1/state Bearer ${TOKEN}`), `GET /v1/state の Authorization: ${auths.join(" / ")}`);

      // (e) JSON の null のような形の違う知らせは、ログに出して飛ばし、常駐は続けて次の出来事を受ける（下の (c)(d) で確かめる）
      sockets[0].send("null");
      // 配列は null と違い .type を読んでも落ちないので、ログに出ることだけで確かめる
      sockets[0].send("[]");
      // (c)(d) 繋いだ後に届いた出来事のうち、自分の project のセッションのものだけを知らせる
      const send = (event) => sockets[0].send(JSON.stringify({ type: "event", event }));
      send({ seq: LAST_SEQ + 1, session: "session_other", kind: "impl", repo: "o/r", issue: 13, stage: "started" });
      send({ seq: LAST_SEQ + 2, session: "session_own", kind: "impl", repo: "o/r", issue: 12, stage: "started" });
      await waitFor(
        () => `知らせを残して cloud-cursor を進める（常駐の stderr: ${stderr}）`,
        () => readOrEmpty(cursor) === `${LAST_SEQ + 2}\n`,
      );
      assert.equal(readOrEmpty(pending), "実装 #12（o/r）のセッションが着手した\n");
      await waitFor(
        () => `形の違う知らせを飛ばしたログ（常駐の stderr: ${stderr}）`,
        () => stderr.includes("読めない知らせを飛ばしました: null") && stderr.includes("読めない知らせを飛ばしました: []"),
      );
    } catch (e) {
      // 上で落ちたときは、下の終わり方の確かめで元の失敗を隠さない
      failed = true;
      throw e;
    } finally {
      // cloud-watch.pid が自分の PID でなくなった常駐は、5 秒ごとの確かめで終わる
      writeFileSync(join(project, "cloud-watch.pid"), "999999999\n");
      const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 10000))]);
      if (code === "timeout") child.kill("SIGKILL");
      server.stop(true);
      if (!failed) assert.equal(code, 0, `常駐が終わらない（stderr: ${stderr}）`);
    }
  },
  30000,
);
