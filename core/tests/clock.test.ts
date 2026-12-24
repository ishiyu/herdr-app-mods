// bash から移したコマンドが書く時刻の形（src/lib/clock.ts）。前の版の date・jq の出力と同じ文字にそろえる
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { localDateHourMinute, localHourMinute, localStampWithOffset, parseUtcStamp, utcStamp } from "../src/lib/clock.ts";

test("utcStamp はミリ秒を付けない UTC の秒までで、parseUtcStamp はその形だけを読む", () => {
  const date = new Date("2026-12-24T05:06:07.890Z");
  assert.equal(utcStamp(date), "2026-12-24T05:06:07Z");
  assert.equal(parseUtcStamp("2026-12-24T05:06:07Z").getTime(), Date.UTC(2026, 11, 24, 5, 6, 7));
  assert.throws(() => parseUtcStamp("2026-12-24T05:06:07.890Z"));
  assert.throws(() => parseUtcStamp("2026-12-24 05:06:07"));
});

test("手元の時刻は、同じ TZ の date と同じ文字（時差は : を挟まない）", () => {
  const saved = process.env.TZ;
  try {
    // 時差が正・0・分の端数つきの負の TZ で比べる。bun test は TZ を UTC にして動くので、date にも同じ TZ を渡す
    for (const zone of ["Asia/Tokyo", "UTC", "America/St_Johns"]) {
      process.env.TZ = zone;
      // date +%s と同じ時点の時刻で比べる（別々に時刻を取ると秒の境目でずれる）
      const out = execFileSync("date", ["+%s %Y-%m-%dT%H:%M:%S%z %H:%M"], { encoding: "utf8", env: { ...process.env, TZ: zone } }).trim();
      const [seconds, ...expected] = out.split(" ");
      const date = new Date(Number(seconds) * 1000);
      assert.equal(`${localStampWithOffset(date)} ${localHourMinute(date)}`, expected.join(" "), zone);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test("localDateHourMinute は手元の日付と時と分（jq の strflocaltime(\"%Y-%m-%d %H:%M\") の形）で、日付も手元の日付", () => {
  const saved = process.env.TZ;
  try {
    // UTC の 2026-12-31 15:30 は、東京では翌年の 1 月 1 日、St. John's（UTC-3:30）では同じ日の昼
    const date = new Date(Date.UTC(2026, 11, 31, 15, 30, 59));
    for (const [zone, expected] of [
      ["Asia/Tokyo", "2027-01-01 00:30"],
      ["UTC", "2026-12-31 15:30"],
      ["America/St_Johns", "2026-12-31 12:00"],
    ]) {
      process.env.TZ = zone;
      assert.equal(localDateHourMinute(date), expected, zone);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});
