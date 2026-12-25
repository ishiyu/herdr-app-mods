// claude の会話の記録（<設定フォルダ>/projects/<作業フォルダ由来の名前>/<会話の id>.jsonl）の読み方。
// 記録には 1 行が数 MB の行（api-request-blob・user）があるので、見る種類の行だけを取り出してから JSON として読む。
// 書きかけの行は JSON として読めないので飛ばす（jq の fromjson? と同じ）
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { isReachableFile, visibleNames } from "../../fs-glob.ts";
import { parseUtcStamp } from "../../clock.ts";
import { compareCodePoints, jqField } from "../../jq.ts";
import { KEEPALIVE_INPUT_HEAD } from "../../keepalive-input.ts";
import { configDirInUse } from "./config-dir.ts";

export type Line = Record<string, unknown>;

// 会話の記録の、先頭から <バイト数> より後ろだけを読む（tail -c +<バイト数 + 1> と同じくバイトで数える）。--resume した大きな記録を
// 起動の待ちで毎秒読んでも、読む量を足された分だけにするため。読めなければ投げる
export function readTranscriptAfter(path: string, offset: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const length = Math.max(0, fstatSync(fd).size - offset);
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buffer, read, length - read, offset + read);
      if (n === 0) break;
      read += n;
    }
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

// 会話の記録ファイルのパス。無ければ null。場所は作業フォルダから作る名前の規則に依存させず、会話の id で探す。
// 設定フォルダは config-dir.ts の configDirInUse から引く
export function transcriptOf(session: string): string | null {
  const config = configDirInUse();
  // bash の glob と同じく名前の順に見る
  for (const name of visibleNames(`${config}/projects`).sort(compareCodePoints)) {
    const file = `${config}/projects/${name}/${session}.jsonl`;
    if (isReachableFile(file)) return file;
  }
  return null;
}

// <バッファ> の行のうち、<断片> のどれかを含むものを前から順に返す（grep -F -e <断片>… と同じ）。last を渡すと後ろの last 行だけ
// （| tail -n <last>）。行の区切りを探すのは断片が現れた所の前後だけにし、数 MB の行を文字列にしない
export function linesContaining(buffer: Buffer, needles: string[], last?: number): string[] {
  const starts = new Map<number, number>();
  for (const needle of needles) {
    const bytes = Buffer.from(needle);
    for (let at = buffer.indexOf(bytes); at !== -1; ) {
      const start = buffer.lastIndexOf(0x0a, at) + 1;
      const newline = buffer.indexOf(0x0a, at);
      const end = newline === -1 ? buffer.length : newline;
      starts.set(start, end);
      if (newline === -1) break;
      at = buffer.indexOf(bytes, newline + 1);
    }
  }
  let ordered = [...starts.entries()].sort((a, b) => a[0] - b[0]);
  if (last !== undefined) ordered = ordered.slice(-last);
  return ordered.map(([start, end]) => buffer.toString("utf8", start, end));
}

// 1 行を JSON のオブジェクトとして読む。書きかけの行（JSON として読めない）とオブジェクトでない行は null
function objectLine(text: string): Line | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Line) : null;
}

// 会話の context の大きさ（トークン数）。本体の会話の最後の assistant の行の usage の入力側の和で、claude の statusline の
// total_input_tokens・/context と同じ値になる。和が 0 の行は context の大きさを表さないので数えない。取れなければ null
export function contextTokensOf(session: string): number | null {
  const file = transcriptOf(session);
  if (file === null) return null;
  let buffer: Buffer;
  try {
    buffer = readFileSync(file);
  } catch {
    // 探した後に消えた・読めない記録は、取れないとみなす
    return null;
  }
  let tokens: number | null = null;
  for (const text of linesContaining(buffer, ['"type":"assistant"'], 50)) {
    const line = objectLine(text);
    if (line === null || line.type !== "assistant" || isSidechain(line)) continue;
    const sum = usageSum(line);
    if (sum !== null && sum > 0) tokens = sum;
  }
  return tokens;
}

// jq の (.isSidechain | not) が偽になる行（null と false のほかは subagent の行とみなす）
function isSidechain(line: Line): boolean {
  return line.isSidechain !== undefined && line.isSidechain !== null && line.isSidechain !== false;
}

// <バッファ> の、<断片> のどれかを含む後ろの <行数> 行のうち、本体の会話の行（JSON のオブジェクトで、subagent の行でないもの）。
// grep … | tail -n <行数> | jq -Rn '[inputs | fromjson? | select(type == "object" and (.isSidechain | not))]' と同じ
export function mainLines(buffer: Buffer, needles: string[], last: number): Line[] {
  return linesContaining(buffer, needles, last)
    .map(objectLine)
    .filter((line): line is Line => line !== null && !isSidechain(line));
}

// 行の timestamp の epoch 秒。jq の .timestamp | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch empty と同じく、文字列でない・
// その形でなければ null
function timestampEpoch(line: Line): number | null {
  if (typeof line.timestamp !== "string") return null;
  try {
    return parseUtcStamp(line.timestamp.replace(/\.[0-9]+Z$/, "Z")).getTime() / 1000;
  } catch {
    return null;
  }
}

// 記録を読む。探した後に消えた・読めない記録は、取れないとみなして null
function readTranscript(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

// 会話の記録に本体の会話の行が最後に足された時刻（epoch 秒）。timestamp を持つ行の最新の時刻で取る。記録の更新時刻で決めない理由と、
// 応答の行に限らない理由は watch.ts の stalledThreads の説明のとおり。lastApiCallEpoch と違い、記録のパスを受け取る。
// 時刻を持つ行が無い・読めなければ null
export function lastLineEpoch(transcript: string): number | null {
  const buffer = readTranscript(transcript);
  if (buffer === null) return null;
  let latest: number | null = null;
  for (const line of mainLines(buffer, ['"timestamp":"'], 50)) {
    const epoch = timestampEpoch(line);
    if (epoch !== null && (latest === null || epoch > latest)) latest = epoch;
  }
  return latest === null ? null : Math.floor(latest);
}

// jq の try (.message.usage | .input_tokens + .cache_creation_input_tokens + .cache_read_input_tokens) catch null | numbers と同じ。
// jq の + は null を無視するので、3 項目のうちある数だけを足す。数でない値があるか、全部無ければ null
function usageSum(line: Line): number | null {
  let usage: unknown;
  try {
    usage = jqField(jqField(line, "message"), "usage");
  } catch {
    return null;
  }
  if (usage !== null && (typeof usage !== "object" || Array.isArray(usage))) return null;
  const values = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]
    .map((key) => (usage as Record<string, unknown> | null)?.[key] ?? null)
    .filter((value) => value !== null);
  if (values.length === 0 || values.some((value) => typeof value !== "number")) return null;
  return (values as number[]).reduce((a, b) => a + b, 0);
}

// 会話の記録を読む。無い・読めなければ、取れないとみなして null
function transcriptBuffer(session: string): Buffer | null {
  const file = transcriptOf(session);
  if (file === null) return null;
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

// jq の (.<欄> | not) が偽になる値（null・false・無いもののほか）
function jqTruthy(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

// 本体の会話の最後のターンが終わっているか。claude はターンの終わりに system の turn_duration の行を書き、次の入力（人の入力・
// バックグラウンドの作業の終わりの知らせ）は user の行になる。
// claude は、そのターンで run_in_background で起動したコマンドやバックグラウンドの subagent が動いている間、ターンを終えても
// hc に working と出す（status.msg は「N shells still running」。前のターンで起動したものだけが動いていれば done と出る）。
// working がターンの途中かこの状態かは、これで見分ける。記録が無い・見る行が無い・読めなければ null
export function turnEnded(session: string): boolean | null {
  const buffer = transcriptBuffer(session);
  if (buffer === null) return null;
  let last: Line | null = null;
  for (const text of linesContaining(buffer, ['"type":"user"', '"type":"assistant"', '"subtype":"turn_duration"'], 50)) {
    const line = objectLine(text);
    if (line !== null && !isSidechain(line)) last = line;
  }
  return last === null ? null : last.subtype === "turn_duration";
}

// 本体の会話が prompt cache を最後に使った時刻（epoch 秒）。cache の寿命は要求のたびに延びるので、本体の会話の最後の要求の時刻を、
// assistant の行（応答）と system の away_summary の行（席を外して約 3 分後に作られる要約。本体と同じ前置きを読むので寿命が延びる）の
// 新しいほうの timestamp で取る。subagent（isSidechain）の要求は本体の cache を延ばさず、エラーの行（isApiErrorMessage）と
// 合成の行（model が <synthetic>。中断・利用枠の上限など）は API の応答でないので数えない。
// assistant の行の timestamp は応答を書いた時刻で、cache の寿命の起点（要求の開始）より遅い。差は直近の記録で p99.9 が 151 秒・
// 最大 275 秒（t052）なので、呼び出し側は数分の余裕を持たせる。api-request の行は断られた要求（429 など）にも書かれるので使わない。
// 読めない時刻の行は飛ばす。取れなければ null
export function lastApiCallEpoch(session: string): number | null {
  const buffer = transcriptBuffer(session);
  if (buffer === null) return null;
  let latest: number | null = null;
  for (const text of linesContaining(buffer, ['"type":"assistant"', '"subtype":"away_summary"'], 50)) {
    const line = objectLine(text);
    if (line === null || isSidechain(line) || typeof line.timestamp !== "string") continue;
    let counted: boolean;
    try {
      counted =
        (line.type === "assistant" && !jqTruthy(line.isApiErrorMessage) && jqField(jqField(line, "message"), "model") !== "<synthetic>") ||
        (line.type === "system" && line.subtype === "away_summary");
    } catch {
      // message が文字列などで model を読めない行は、応答の行とみなさない
      continue;
    }
    if (!counted) continue;
    let epoch: number;
    try {
      epoch = parseUtcStamp(line.timestamp.replace(/\.[0-9]+Z$/, "Z")).getTime() / 1000;
    } catch {
      continue;
    }
    if (latest === null || epoch > latest) latest = epoch;
  }
  return latest === null ? null : Math.floor(latest);
}

// 会話の記録の 1 行の本文（文字列か、text の塊の最初の text）。無ければ null
export function inputText(content: unknown): unknown {
  if (typeof content === "string") return content;
  // jq の .[]? と同じく、配列とオブジェクトのほかは塊が無いとみなす
  const blocks = Array.isArray(content) ? content : content !== null && typeof content === "object" ? Object.values(content) : [];
  // jq と同じく全部の塊の type を読んでから最初の text を取る（type を読めない塊があれば、text の塊の後ろでも失敗する）
  const texts = blocks.filter((block) => jqField(block, "type") === "text").map((block) => jqField(block, "text"));
  return texts.length > 0 ? texts[0] : null;
}

// 人の入力か（本文が無い・バックグラウンドの作業の終わりの知らせ・バックグラウンドの subagent の結果の受け渡し（<agent-message）・
// 見張りが cache を延ばす入力でない）。prompt-submitted も、これが偽の入力では印を消さない。受け渡しは
// prompt-submitted が input-transcript-size を書かないので、ターンの途中に queued_command として渡っても人の入力に数えない
export function fromHuman(text: unknown): boolean {
  if (text === null) return false;
  if (typeof text !== "string") throw new Error(`本文が文字列ではありません: ${JSON.stringify(text).slice(0, 100)}`);
  return !(
    text.startsWith("<task-notification>") ||
    text.startsWith("<agent-message") ||
    text.startsWith(KEEPALIVE_INPUT_HEAD)
  );
}

// user の行のうち、isMeta でなく、本文が人の入力のもの。turn-stopped-judge はこれだけを人の入力に数える（queued_command を数えると、
// 作業中に送った質問に同じターンで返事だけで答えたときに done を付け直すが、そのターンの前に使ったツールで続きの作業と見分けられない）
export function humanUserLine(line: Line): boolean {
  return line.type === "user" && line.isMeta !== true && fromHuman(inputText(jqField(jqField(line, "message"), "content")));
}

// 人の入力の行。user の行と、作業中に送られて順番待ちから渡った入力（queued_command の attachment。本文は .attachment.prompt）
export function humanInput(line: Line): boolean {
  if (humanUserLine(line)) return true;
  if (line.type !== "attachment") return false;
  const attachment = jqField(line, "attachment");
  return jqField(attachment, "type") === "queued_command" && fromHuman(inputText(jqField(attachment, "prompt")));
}

// 会話の記録の、先頭から <バイト数> より後ろ（tail -c +<バイト数 + 1> と同じくバイトで数える）に、本体の会話の人の入力が
// あるか。<バイト数> が記録の大きさ以上なら absent。記録を読めない・形が違って判定できなければ unreadable
export function humanInputAfter(transcript: string, size: number): "found" | "absent" | "unreadable" {
  let buffer: Buffer;
  try {
    buffer = readTranscriptAfter(transcript, size);
  } catch {
    return "unreadable";
  }
  try {
    for (const text of linesContaining(buffer, ['"type":"user"', '"queued_command"'])) {
      const line = objectLine(text);
      if (line === null || line.isSidechain === true) continue;
      if (humanInput(line)) return "found";
    }
  } catch {
    return "unreadable";
  }
  return "absent";
}

// 会話の記録の、先頭から <バイト数> より後ろ（tail -c +<バイト数 + 1> と同じくバイトで数える）で、最初のメッセージのターンが
// どこまで進んだか。記録を読めなければ null。
//   none      メッセージ（type が user の行）がまだ無い。記録のファイルが無いときも
//   received  メッセージはあるが、その後に API への送信（api-request・api-request-shape）も応答（assistant）も無い
//   started   メッセージの後に API への送信か応答がある
// claude は API に送る前に取り消されたメッセージを会話から外して入力欄に戻すが、記録の user の行は残す（t044）ので、user の行だけでは
// ターンが始まったと言えない。--resume では既存の記録に追記され、メッセージより前にほかの行も書かれるので、大きさの増加では判定しない
export type TurnProgress = "none" | "received" | "started";
export function turnProgressAfter(session: string, offset: number): TurnProgress | null {
  const file = transcriptOf(session);
  if (file === null) return "none";
  let buffer: Buffer;
  try {
    buffer = readTranscriptAfter(file, offset);
  } catch (e) {
    console.error((e as Error).message);
    return null;
  }
  let progress: TurnProgress = "none";
  // 記録には 1 行が数 MB の行（api-request-blob）があるので、見る種類の行だけを取り出してから読む
  const needles = ['"type":"user"', '"type":"assistant"', '"type":"api-request"', '"type":"api-request-shape"'];
  for (const text of linesContaining(buffer, needles)) {
    let line: unknown;
    try {
      line = JSON.parse(text);
    } catch {
      // 書きかけの行は JSON として読めないので飛ばす
      continue;
    }
    if (typeof line !== "object" || line === null || Array.isArray(line)) continue;
    const type = (line as { type?: unknown }).type;
    if (progress === "none" && type === "user") progress = "received";
    else if (progress === "received" && (type === "api-request" || type === "api-request-shape" || type === "assistant")) progress = "started";
  }
  return progress;
}
