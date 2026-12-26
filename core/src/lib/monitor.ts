// 監視の部品（monitor/src/<名前>/）の約束と、monitor/monitors.json の登録からの読み込み。中核は部品の名前もクラウドのセッションの
// 知識も持たず、登録した部品の全部を登録の順に回す（host・agent と違い、先頭の 1 つではない）
import { type EachRegistered, loadEachRegistered } from "./registry.ts";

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
  // 見張り（bin/watch）が周期ごとに、登録の順・並びの順に呼ぶ確かめ。1 つが投げても後ろの確かめは回る
  checks?: MonitorCheck[];
  // coordinator の prompt の {monitor_lines} の行に差し込む行の全文（bin/render-prompt.ts の expandPartMarks）。部品の知らせを
  // coordinator がどう受けるかを、中核の prompt に部品の知識を置かずに伝えるため
  coordinatorPromptLine?: string;
};
// 周期ごとの確かめに渡すもの。now は epoch 秒。inCharge は見張りがまだ担当か（coordinator が動いていて、watch.pid が自分の PID）で、
// 何件も送る確かめは、送る前ごとに確かめる（1 件に数十秒かかることがあり、その間に新しい見張りに替わりうる）
export type MonitorTick = { projectDir: string; now: number; inCharge: () => boolean };
// name は確かめが投げたときに見張りが出す文（watch: <name> が失敗しました…）に入る。host に問い合わせる確かめ（hostTerminals）は
// Promise を返してよく、見張りは終わるまで待ってから次の確かめに進む
export type MonitorCheck = { name: string; run: (tick: MonitorTick) => void | Promise<void> };

export type RegisteredMonitor = { name: string; monitor: Monitor };

let loaded: RegisteredMonitor[] | null = null;

// 登録した部品のうち読めた部品。import した時点では読まず、呼ばれたときに読む（open・pr-watch のほかの経路が、登録の誤りで止まらない
// ように）。1 プロセスで 1 回だけ読む（読めなかった部品の文も 1 回だけ出す。open は 1 プロセスで常駐の起動と prompt の描画を何度も呼ぶ）。
// 登録ファイルそのものが読めなければ、登録ファイルのパスと理由を入れて投げ、次に呼ばれたときに読み直す
export function monitors(): RegisteredMonitor[] {
  loaded ??= usableMonitors(() => loadEachRegistered<Monitor>("monitor/monitors.json"));
  return loaded;
}

// 部品ごとの読み込みの結果から、読めなかった部品は名前と理由を stderr に出して飛ばし、読めた部品を登録の順に返す（1 つの部品の
// 読み込みの誤りで、ほかの部品の常駐・確かめ・受け渡し・prompt の行まで止まらないように）。loadEach が投げればそのまま投げる。
// loadEach は単体テストが読めない部品を混ぜた登録を渡すため
export function usableMonitors(loadEach: () => EachRegistered<Monitor>[]): RegisteredMonitor[] {
  const usable: RegisteredMonitor[] = [];
  for (const each of loadEach()) {
    if ("error" in each) console.error(`監視の部品 ${each.name} を読み込めないので使いません: ${each.error}`);
    else usable.push({ name: each.name, monitor: each.impl });
  }
  return usable;
}

// open が、登録の順に部品の常駐を起動する。登録を読めない・部品が投げた・起動しない・起動できないときも coordinator は開く
// （その部品の知らせが届かないだけ）ので、理由を stderr に出して進む。load は単体テストが登録の誤りと投げる部品を渡すため
export function startMonitorDaemons(
  projectDir: string,
  coordinatorPid: string,
  runChild: (argv: string[]) => boolean,
  load: () => RegisteredMonitor[] = monitors,
): void {
  let registered: RegisteredMonitor[];
  try {
    registered = load();
  } catch (e) {
    console.error(`監視の部品の登録を読めないので、監視の常駐を起動しません: ${(e as Error).message}`);
    return;
  }
  for (const { name, monitor } of registered) {
    if (monitor.daemon === undefined) continue;
    let daemon: MonitorDaemon;
    try {
      daemon = monitor.daemon(projectDir, coordinatorPid);
    } catch (e) {
      console.error(`監視の部品 ${name} の常駐を決められないので、起動しません: ${(e as Error).message}`);
      continue;
    }
    if ("skip" in daemon) console.error(daemon.skip);
    else if (!runChild(daemon.argv)) console.error(daemon.failed);
  }
}

// 見張りが起動時に 1 回呼び、周期ごとに回す確かめを集める。登録の順、部品の中では checks の並びの順に平らにし、checks の無い部品は
// 飛ばす。登録を読めなければ見張りは止めず（止まると coordinator を開き直すまで中核の確かめも無くなる）、理由を stderr に出して空を返す。
// load は startMonitorDaemons と同じ
export function monitorChecks(load: () => RegisteredMonitor[] = monitors): MonitorCheck[] {
  let registered: RegisteredMonitor[];
  try {
    registered = load();
  } catch (e) {
    console.error(`監視の部品の登録を読めないので、監視の部品の周期ごとの確かめを回しません: ${(e as Error).message}`);
    return [];
  }
  return registered.flatMap(({ monitor }) => monitor.checks ?? []);
}

// 見張りが周期ごとに、確かめを並びの順に 1 つずつ、終わるまで待って回す。見張りは周期の間を同期の sleep で待つので、待たずに
// 次へ進むと、非同期の確かめは周期の間に進まず、失敗も拾えない。1 つが投げても・reject しても見張りを終わらせず（終わると
// coordinator を開き直すまで見張りが無くなる）、理由を stderr に出して後ろの確かめを回す
export async function runChecksInTurn(checks: [string, () => void | Promise<void>][]): Promise<void> {
  for (const [name, check] of checks) {
    try {
      await check();
    } catch (e) {
      console.error(`watch: ${name} が失敗しました（次の周期で見直します）: ${(e as Error).message}`);
    }
  }
}

// pr-watch が、thread の外の PR のマージ・close を登録の順に部品に渡す。登録を読めない・部品が投げたときは理由を stderr に出して
// 進む（pr-watch は prs.json を書いた後なので、ここで止まるとその呼び出しの PR の知らせを失う）。load は startMonitorDaemons と同じ
export function tellOutsidePrsClosed(
  projectDir: string,
  closed: OutsidePrClosed[],
  load: () => RegisteredMonitor[] = monitors,
): void {
  let registered: RegisteredMonitor[];
  try {
    registered = load();
  } catch (e) {
    console.error(`監視の部品の登録を読めないので、thread の外の PR のマージ・close を渡せませんでした: ${(e as Error).message}`);
    return;
  }
  for (const { name, monitor } of registered) {
    try {
      monitor.onOutsidePrsClosed?.(projectDir, closed);
    } catch (e) {
      console.error(`監視の部品 ${name} が thread の外の PR のマージ・close を扱えませんでした: ${(e as Error).message}`);
    }
  }
}
