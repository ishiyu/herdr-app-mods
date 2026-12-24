// フォルダを含む git の repo の元の checkout。repo 固有の決まりと auto-memory の索引は元の checkout の側にある（worktree には無い）ので、
// 渡されたパスを元の checkout に直してから引く。render-prompt.ts（auto-memory の索引）と start.ts（thread 用の決まりを写す repo）が使う
import { execFileSync } from "node:child_process";

// <フォルダ> を含む git の repo の元の checkout（worktree なら main の側）。git の repo でなければ null
export function repoCheckoutOf(dir: string): string | null {
  let common: string;
  try {
    common = execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (e) {
    // git が 0 でない終了コードで終わったのは repo の外。git を起動できないのは失敗として返す
    if (typeof (e as { status?: unknown }).status === "number") return null;
    throw e;
  }
  // bash の $(…) と同じく、末尾の改行をすべて落とす
  common = common.replace(/\n+$/, "");
  const slash = common.lastIndexOf("/");
  return slash < 0 ? common : common.slice(0, slash);
}
