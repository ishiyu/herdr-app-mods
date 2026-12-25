// 監視の部品（monitor/src/<名前>/）の約束と、monitor/monitors.json の登録からの読み込み。中核は部品の名前もクラウドのセッションの
// 知識も持たず、登録した部品の全部を登録の順に回す（host・agent と違い、先頭の 1 つではない）
import { loadAllRegistered } from "./registry.ts";

// 常駐のコマンド。起動するなら argv と、起動できなかったときに出す文。起動しないなら理由
export type MonitorDaemon = { argv: string[]; failed: string } | { skip: string };
// thread の外の PR がマージ・close された。pr は prs.json の number をそのまま渡す
export type OutsidePrClosed = { repo: string; issue: number; pr: unknown; merged: boolean };
export type Monitor = {
  // open が coordinator の terminal の子として起動する常駐。open の中で同期で呼ばれる
  daemon?: (projectDir: string, coordinatorPid: string) => MonitorDaemon;
  // pr-watch が呼び出しのたびに呼ぶ（thread の外の PR が閉じなかった呼び出しでも空の並びで呼ぶ。部品が前に書けなかった分を
  // 書き直す機会にするため）
  onOutsidePrsClosed?: (projectDir: string, closed: OutsidePrClosed[]) => void;
  // coordinator の prompt の {monitor_lines} の行に差し込む行の全文（bin/render-prompt.ts の expandPartMarks）。部品の知らせを
  // coordinator がどう受けるかを、中核の prompt に部品の知識を置かずに伝えるため
  coordinatorPromptLine?: string;
};

let loaded: { name: string; monitor: Monitor }[] | null = null;

// 登録した部品。import した時点では読まず、呼ばれたときに読む（open・pr-watch のほかの経路が、登録の誤りで止まらないように）。
// 1 プロセスで 1 回だけ読む。読めなければ登録ファイルのパスと理由を入れて投げる
export function monitors(): { name: string; monitor: Monitor }[] {
  loaded ??= loadAllRegistered<Monitor>("monitor/monitors.json").map(({ name, impl }) => ({ name, monitor: impl }));
  return loaded;
}
