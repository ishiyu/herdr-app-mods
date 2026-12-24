// _host.sh の host_events の hc の側。`hc events --json` の行を stdin で受け、host の terminal 全部を host_terminals と同じ形
// （{address, state, status, cwd} の配列）にして、前に出したものと変わったときだけ 1 行出す。heartbeat では出さない。読み替えは
// lib/host.ts の hcEventsReader（TS の hostEvents と同じもの）。
// stdin が閉じたら何も出さずに 0 で終わる。hc が終わった理由（hc が stderr に出したもの）と終了コードは、host_events が
// そのまま呼び出し側へ通す（ここで理由を足すと、hc の理由より後ろの 1 行になり、最後の 1 行を読む呼び出し側に hc の理由が残らない）
//
// usage: hc events --json | bun hc-events.ts
import { createInterface } from "node:readline";
import { hcEventsReader } from "../lib/host.ts";

const read = hcEventsReader();
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const changed = read(line);
  if (changed !== null) process.stdout.write(`${changed.line}\n`);
});
lines.on("close", () => {
  process.exit(0);
});
