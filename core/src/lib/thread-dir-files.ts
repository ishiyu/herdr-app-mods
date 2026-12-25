// project の thread のフォルダ（threads/t*/）のファイルを集める補助と、そのファイルに書いた時刻を読む補助。見張り（bin/watch）の
// 確かめと、見張りが回す監視の部品（monitor/src/overdue/）が同じ集め方・読み方をするよう、ここだけで決める
import { visibleNames } from "./fs-glob.ts";
import { compareCodePoints } from "./jq.ts";
import { isFileOrThrow } from "./project-config.ts";
import { firstLineOf } from "./report-mark.ts";

// threads/t*/<名前> のうちファイルであるもののパス。bash の glob と同じく名前の順
export function threadFilesNamed(projectDir: string, name: string): string[] {
  return visibleNames(`${projectDir}/threads`)
    .filter((id) => id.startsWith("t"))
    .sort(compareCodePoints)
    .map((id) => `${projectDir}/threads/${id}/${name}`)
    .filter(isFileOrThrow);
}

// ファイルの最初の行の時刻（epoch 秒）。数でない・無い時刻は 0 とみなす（bash の版の [[ =~ ^[0-9]+$ ]] || due=0 と同じ）
export function dueEpochOf(file: string): number {
  const due = firstLineOf(file);
  return /^[0-9]+$/.test(due) ? Number(due) : 0;
}
