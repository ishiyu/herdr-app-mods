// JSON のファイルを書き終えてから置き換える。書く間に読んだ側（一覧の mod・report など）が、途中までのファイルや空のファイルを
// 読まないようにするため。中身は jq の出力と同じ 2 字下げで、末尾に改行を付ける（_lib.sh の write_line に jq の出力を渡した形と同じ）
import { renameSync, rmSync, writeFileSync } from "node:fs";

// 書けなかったら、元のファイルを残し、一時ファイルを消してから投げ直す
export function writeJsonFile(path: string, value: unknown): void {
  const tmp = `${path}.tmp.${process.pid}`;
  try {
    // jq は DEL（U+007F）を \u007f と書き、JSON.stringify はそのまま書く。jq の出力とバイト単位でそろえる。
    // DEL は JSON の文字列の中にしか現れないので、全体を置き換えてよい
    writeFileSync(tmp, `${JSON.stringify(value, null, 2).replaceAll("\x7f", "\\u007f")}\n`);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
