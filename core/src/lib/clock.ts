// TS のコマンドが書く時刻の形。同じファイルを書く・読む bash のコマンド（start・cleanup など）の date・jq の出力と同じ文字に
// そろえる。手元の時刻は TZ に従う（date・jq と同じ）

const pad = (n: number): string => String(n).padStart(2, "0");

// UTC の秒まで（date -u +%Y-%m-%dT%H:%M:%SZ・jq の todate と同じ形。ミリ秒は付けない）
export function utcStamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

// jq の fromdateiso8601 と同じく、utcStamp の形だけを受け付ける
export function parseUtcStamp(text: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text)) {
    throw new Error(`時刻が YYYY-MM-DDTHH:MM:SSZ の形ではありません: ${text}`);
  }
  return new Date(text);
}

// 手元の時と分（jq の strflocaltime("%H:%M") と同じ形）
export function localHourMinute(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 手元の日付と時と分（jq の strflocaltime("%Y-%m-%d %H:%M") と同じ形）
export function localDateHourMinute(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${localHourMinute(date)}`;
}

// 手元の時刻と時差（date +%Y-%m-%dT%H:%M:%S%z と同じ形。時差は +0900 のように : を挟まない）
export function localStampWithOffset(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${zone}`;
}
