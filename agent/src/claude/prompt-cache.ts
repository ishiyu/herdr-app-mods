// claude の prompt cache の寿命の前提と、会話の記録から読む最後の要求の cache の寿命。見張り（bin/watch）と補助
// （bin/thread-keepalive）が、cache を切れる前に延ばす時刻と、延ばしてよいかを決めるのに使う
import { readFileSync } from "node:fs";
import { mainLines } from "./transcript.ts";

// 最後の応答からこの分数がたったら延ばす。LATEST_MIN 分を過ぎたら送らない（切れているかもしれず、送ると受けたターンが会話の
// 全体を書き直す）。cache の寿命は最後の要求の開始から 1 時間で、応答の行の時刻は要求の開始より最大 4 分半ほど遅い
// （transcript.ts の lastApiCallEpoch）
export const IDLE_MIN = 50;
export const LATEST_MIN = 55;

// 会話の最後の要求の cache の寿命（最後の api-request の行の cacheControl の最後の ttl。読めなければ unknown）と、最後の応答が
// API のエラーか。利用枠を超えて usage credits を使う間は寿命が 5m になり、延ばす入力を送る前に切れている。利用枠の上限などで
// 断られている間は、送っても断られる。記録を読めなければ null
export function lastRequestCacheOf(transcript: string): { ttl: string; apiError: boolean } | null {
  let buffer: Buffer;
  try {
    buffer = readFileSync(transcript);
  } catch {
    return null;
  }
  const lines = mainLines(buffer, ['"type":"assistant"', '"type":"api-request"'], 50);
  const request = lines.filter((line) => line.type === "api-request").at(-1);
  const answer = lines.filter((line) => line.type === "assistant").at(-1);
  const controls = request?.cacheControl;
  const ttls = (Array.isArray(controls) ? controls : controls !== null && typeof controls === "object" ? Object.values(controls) : []).map(
    (control) => (control as { value?: { ttl?: unknown } } | null)?.value?.ttl ?? null,
  );
  const ttl = ttls.at(-1);
  return {
    ttl: ttl === undefined || ttl === null || ttl === false ? "unknown" : typeof ttl === "string" ? ttl : JSON.stringify(ttl),
    apiError: answer?.isApiErrorMessage === true,
  };
}
