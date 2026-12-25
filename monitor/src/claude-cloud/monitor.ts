// claude.ai のクラウドのセッションの見張りの部品。中核（core/src/lib/monitor.ts）が monitor/monitors.json の登録から読み込む。
// 中核はクラウドのセッションの知識を持たず、常駐を起動するかの判断と、Workers に書くかの判断はここが持つ
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Monitor, MonitorDaemon, OutsidePrClosed } from "../../../core/src/lib/monitor.ts";
import { cloudHubConfigFile, cloudHubUrl, cloudWatchSource } from "./cloud-watch-config.ts";
import { postToHub } from "./hub.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

// クラウドのセッションの知らせの常駐（cloud-watch.mjs）。読む先は手元の設定で選ぶ（cloud-watch-config.ts の cloudWatchSource。
// 既定の github は設定が要らない）。読む先が workers で Workers の URL が無ければ起動しない。起動しなくても coordinator は開く
// （クラウドのセッションの着手・終わりを知らせないだけ）ので、open は理由を出して進む
function daemon(projectDir: string, coordinatorPid: string): MonitorDaemon {
  const source = cloudWatchSource();
  if (source === null) return { skip: "クラウドのセッションの知らせの常駐の設定が読めないので、着手・終わりを coordinator に知らせません" };
  if (source === "workers" && cloudHubUrl() === null) {
    return {
      skip: `読む先が workers だが Workers の URL（${cloudHubConfigFile()} の URL=）が無いので、クラウドのセッションの着手・終わりを coordinator に知らせません`,
    };
  }
  return {
    argv: [join(HERE, "cloud-watch.mjs"), projectDir, coordinatorPid],
    failed: "クラウドのセッションの知らせの常駐を起動できないので、着手・終わりを coordinator に知らせません",
  };
}

// thread の外の PR のマージ・close を、Workers の issue の表に書く（user が決めた。クラウドのセッションの状態の一覧で、issue が
// 閉じたことまで見えるように）。読む先が workers でない（既定の github）か、Workers の URL が無い Mac では書かない（読む先を github に
// した Mac は Workers を知らない）。判定の時間（POLL_SEC など）の誤りでは書くのをやめない。読む先の値の誤り・設定を読めないときは、
// cloudWatchSource が理由を出して null を返すので書かない。閉じた PR が無くても呼ばれ、前に書けなかった本文を書き直す
function onOutsidePrsClosed(projectDir: string, closed: OutsidePrClosed[]): void {
  if (cloudWatchSource() !== "workers") return;
  const url = cloudHubUrl();
  if (url === null) return;
  postToHub(
    projectDir,
    url,
    closed.map(({ repo, issue, pr, merged }) => ({ kind: "impl", stage: merged ? "merged" : "closed", repo, issue, pr })),
  );
}

export default { daemon, onOutsidePrsClosed } satisfies Monitor;
