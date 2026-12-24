// bash のコマンドが jq で読む値を、同じ結果になるように読む。TS のコマンドと lib が使う

// jq の .<名前> と同じ。null・無いものからは null、オブジェクトからは値（無ければ null）、ほかの型では jq と同じく投げる
export function jqField(value: unknown, key: string): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && !Array.isArray(value)) return (value as Record<string, unknown>)[key] ?? null;
  throw new Error(`${JSON.stringify(value).slice(0, 100)} の .${key} を読めません`);
}

// jq -r の出力の 1 行と同じ文字。null と無い値は "null"、文字列はそのまま、ほかは JSON の書き方
export function jqRaw(value: unknown): string {
  if (value === undefined || value === null) return "null";
  return typeof value === "string" ? value : JSON.stringify(value);
}

// jq -r '<式> // empty' と同じ。無い・null・false は空
export function jqRawOrEmpty(value: unknown): string {
  return value === undefined || value === null || value === false ? "" : jqRaw(value);
}

// 文字列を jq の sort・group_by と同じコードポイント順に比べる。UTF-8 のバイトの順はコードポイントの順と同じ。JavaScript の < は UTF-16 の単位で比べ、
// U+FFFF より上の字で順が変わる
export function compareCodePoints(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
