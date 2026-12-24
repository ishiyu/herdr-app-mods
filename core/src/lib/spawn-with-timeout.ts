// 子のプロセスを起動して stdout と終了コードを非同期で待ち、決めた秒数を過ぎたら止める。bin/next-actions が claude -p に使う。
// bin の入口は import すると動くので、打ち切りの経路を単体テストで確かめられるよう lib に置く
import { spawn } from "node:child_process";
import { constants } from "node:os";

// command を起動して、stdout と終了コードを返す。timeoutSec（小数も受ける）を過ぎたら子を止めて timedOut を返す。
// spawnSync でなく非同期で待つのは、待つ間も呼び出し元のシグナルの処理（実行中の印を消すなど）を動かすため
export function spawnWithTimeout(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutSec: number },
): Promise<{ timedOut: true } | { timedOut: false; code: number; stdout: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "inherit"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    // 待ち続ける handle を残さないよう、終わったら timer を外す
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      done({ timedOut: true });
    }, options.timeoutSec * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // シグナルで止まったときは、シェルと同じく 128 + シグナルの番号を終了コードにする
      const status = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
      done({ timedOut: false, code: status, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}
