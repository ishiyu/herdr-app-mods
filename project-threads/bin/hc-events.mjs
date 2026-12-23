// _host.sh の host_events の hc の側。`hc events --json` の行を stdin で受け、host の terminal 全部を host_terminals と同じ形
// （{address, state, status, cwd} の配列）にして、前に出したものと変わったときだけ 1 行出す。heartbeat では出さない。
// hc events は終わらずに流し続けるものなので、stdin が閉じたら失敗として終わる
//
// usage: hc events --json | node hc-events.mjs
import { createInterface } from "node:readline";
import { applyHcMessage } from "./hc-terminals.mjs";

let table = new Map();
let last = null;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stderr.write(`hc events の行を JSON として読めません: ${line.slice(0, 200)}\n`);
    return;
  }
  const applied = applyHcMessage(table, msg);
  if (!applied.changed) return;
  table = applied.table;
  const out = JSON.stringify([...table.values()]);
  if (out === last) return;
  last = out;
  process.stdout.write(`${out}\n`);
});
lines.on("close", () => {
  process.stderr.write("hc events が終わりました\n");
  process.exit(1);
});
