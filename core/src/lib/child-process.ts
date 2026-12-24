// 子のプロセスの出力を受けるときの上限と、spawnSync が失敗したときの理由の文。bin/next-actions・bin/umbrella・lib/host.ts・
// lib/umbrella-fetch.ts が分け合う
import type { SpawnSyncReturns } from "node:child_process";

// 子の stdout・stderr を受ける上限（バイト）。spawnSync・execFile の既定の 1 MiB では、claude plugin list --json（scope local の
// 登録が会話の起動ごとに増え、数 MB になる）が途中で打ち切られる。件数が今の何十倍になっても足りる大きさにしておく
export const CHILD_MAX_BUFFER = 256 * 1024 * 1024;

// spawnSync の結果が失敗なら理由の文、成功なら null。理由は error があればその code と message、無くてシグナルで止まったら
// シグナルの名前、どちらでもなければ終了コード。上限を超えた（ENOBUFS）ときは子が止められて終了コードやシグナルも立つが、
// それは止められた結果なので error を出す（Bun は子が先に終わっていると status 0 のまま error を立てる）
export function spawnFailure(result: Pick<SpawnSyncReturns<unknown>, "error" | "status" | "signal">): string | null {
  const { error } = result;
  if (error !== undefined) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === undefined ? error.message : `${code}: ${error.message}`;
  }
  if (result.signal !== null) return `シグナル ${result.signal} で止まりました`;
  if (result.status !== 0) return `終了コード ${result.status}`;
  return null;
}
