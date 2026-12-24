// relay の --attach で添えるフォルダの中を見て回る。relay の入口は import されたら動くので、単体テストから呼べるようにここに置く
import { lstatSync, readdirSync } from "node:fs";

export const isEnvName = (name: string): boolean => name === ".env" || name.startsWith(".env.");

// フォルダの中を、シンボリックリンクをたどらずに見て回る（find と同じ）。.env の名前のもの・通常のファイルとフォルダのほかのものの
// 最初の 1 つと、中の通常のファイルの大きさと数。通常のファイルが maxFiles を超えたとき（over を true にする）と、通常のファイルと
// フォルダのほかのものを見つけたとき（other に入れる）は、どちらも断る理由になるので、そこで見回りを止める（待たされるのは 1 個ごとの
// lstat なので、断ると決まったフォルダを最後まで見ない）。over のとき files は maxFiles + 1。over か other のとき、
// bytes・files・env は止めた所までの値。.env の名前のものでは止めない
export function scanDir(
  root: string,
  maxFiles: number,
): { env: string | null; other: string | null; bytes: number; files: number; over: boolean } {
  const found = { env: null as string | null, other: null as string | null, bytes: 0, files: 0 };
  // 止めるときは true を返し、上のフォルダの見回りも止めさせる
  const walk = (dir: string): boolean => {
    for (const name of readdirSync(dir)) {
      const path = `${dir}/${name}`;
      const stat = lstatSync(path);
      if (isEnvName(name)) found.env ??= path;
      if (stat.isFile()) {
        found.bytes += stat.size;
        found.files += 1;
        if (found.files > maxFiles) return true;
      } else if (stat.isDirectory()) {
        if (walk(path)) return true;
      } else {
        found.other = path;
        return true;
      }
    }
    return false;
  };
  walk(root);
  return { ...found, over: found.files > maxFiles };
}
