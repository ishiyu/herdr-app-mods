// project.json の umbrella を、stat が前と違うときだけ読んで覚えておく。pj ls が使う。
// thread のファイル（thread-files.ts）と同じく、変わったかどうかは stat の mtime・size・inode で見て、変わったときだけ開く

import * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { umbrellaLabel } from "../state.js";
import { RECHECK_MS, type ThreadFs } from "./thread-files.ts";

// node:fs/promises のうち使うもの。テストで差し替える
export type ProjectFs = Pick<ThreadFs, "stat" | "readFile">;

export class ProjectFile {
  path: string;
  stamp: string | null = null;
  umbrella = "";
  error: string | null = null;
  fs: ProjectFs;
  onChange: () => void;
  recheckMs: number;

  constructor(
    project: string,
    { fs = fsPromises, onChange = () => {}, recheckMs = RECHECK_MS }: { fs?: ProjectFs; onChange?: () => void; recheckMs?: number } = {},
  ) {
    this.path = join(project, "project.json");
    this.fs = fs;
    this.onChange = onChange;
    this.recheckMs = recheckMs;
  }

  async refresh(): Promise<void> {
    try {
      const st = await this.fs.stat(this.path);
      const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
      if (stamp === this.stamp) return;
      this.umbrella = umbrellaLabel(JSON.parse(await this.fs.readFile(this.path, "utf8")));
      this.stamp = stamp;
      this.error = null;
    } catch (e) {
      this.stamp = null;
      this.error = `project.json を読めません: ${(e as Error).message}`;
    }
  }

  // project.json の知らせ。ThreadFiles.handleWatch と同じく RECHECK_MS 後にもう一度見比べる（理由は thread-files.ts の RECHECK_MS）。
  // 読めなかったときは stamp を覚えないので、2 回目で読み直す。
  // 読んだ値が変わったかに依らず 2 回とも onChange を呼ぶ（出すかどうかは呼び出し側が判断する）。
  // refresh は失敗を error に覚えて投げないので、onChange が投げなければ reject しない（pj-ls.ts は catch を付けずに呼ぶ）
  async handleWatch(): Promise<void> {
    await this.refresh();
    this.onChange();
    await delay(this.recheckMs);
    await this.refresh();
    this.onChange();
  }
}
