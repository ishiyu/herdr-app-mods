// coordinator・thread・見張りのプログラムを動かす terminal の側（host）との境目。
// 中核のコマンドは host のコマンドを直接呼ばず、ここの host* だけを使う。実装は中核の外（host/src/<名前>/host.ts）に置き、
// host/hosts.json に登録する。中核が特定の host の名前を知らずに済むようにするため。
// 実装は HostDriver の形の default の export を持つ（実装の側で satisfies HostDriver を付ける。読み込みは文字列のパスなので、
// 登録と実装の対応は型の検査に入らない）。
//
// どの実装を使うかは、プロセスごとに 1 回選ぶ。project を引数で受けるコマンドは useHostOf で project.json の host を使い
// （thread・見張りは coordinator の環境を受け継がない所からも動くので、環境ではなく open が記録した名前で決める）、open は
// 開いた環境から選んだ実装を useHost で使う。どちらも呼ばずに host* を呼んだら、detectedHostName の実装を選ぶ。
// useHostOf は、open が記録した project の場所（hostPlace）も実装に渡す（host の中の場所を環境から決められない呼び出し元のため）。
//
// <terminal> は host が付ける番号で、project.json の coordinator.terminal と thread.json の terminal に入る。
// 失敗の理由は host のコマンドが stderr に出したものをそのまま通す（呼び出し側が捨てると決めた所だけ捨てる）
import { readProjectConfig } from "./project-config.ts";
import { loadRegistered, registeredEntries } from "./registry.ts";

const REGISTRY = "host/hosts.json";

// host のコマンドが失敗したときの終了コード。hostGet の 3 は terminal が無いこと
export type HostFailure = { ok: false; code: number };
export type HostDone = { ok: true } | HostFailure;

// 一覧（state.js の rowsOf）が読む terminal の形。status は agent の状態（hostStatus と同じ文字列。分からなければ null）
export type ListTerminal = { address: string; state: string; status: string | null; cwd: string | null };

export type TerminalsRead = { ok: true; terminals: ListTerminal[] } | { ok: false; reason: string };

// 失敗したときだけ host のコマンドの stdout と stderr を返す（うまくいったときの出力は捨てる）。出力は $(… 2>&1) と同じく
// 末尾の改行を落とす
export type HostCaptured = { ok: true } | { ok: false; code: number; output: string };

export type HostDriver = {
  // 起動した thread の terminal に付ける、会話の id の印の名前。hostLaunch が付け、hostFind が探す
  HOST_SESSION_LABEL: string;
  // このプロセスがこの host の terminal の中で動いているか。環境変数だけを見て、host のコマンドは起動しない
  // （detectedHostName が登録の全部に聞くため）
  detect(): boolean;
  // host の実装の名前。利用者向けの文と、host に問い合わせられなかったことを記録に残すときの理由に使う（thread-keepalive の
  // keepalive-state と keepalive.log の理由の列。古いコードの見張りと共有する形なので、同じ host では値を変えない）
  hostName(): string;
  // terminal の中のプログラムを止めるよう利用者に案内するコマンド
  hostStopCommand(terminal: string): string;
  // 会話の id の印（hostLaunch が付ける）で terminal を探すよう利用者に案内するコマンド
  hostFindCommand(session: string): string;
  // このスクリプトが動いている terminal の番号。host の terminal の外なら理由を出して null
  hostSelf(): string | null;
  // terminal の様子の JSON の文字列。呼び出し側が読む欄は .state（live なら動いている）・.cwd（起動した作業フォルダ）・
  // .status.state（agent の状態。working / idle / done / blocked / error。分からなければ無い）・.foreground.argv（前面のプログラムの
  // 引数）だけ。終了コードは、terminal が無ければ 3、読めなければそのほかの 0 でない値
  hostGet(terminal: string, stderr?: "inherit" | "ignore"): { ok: true; json: string } | HostFailure;
  // agent の状態（hostGet の .status.state）。分からなければ空
  hostStatus(terminal: string): { ok: true; status: string } | HostFailure;
  // いま見えている画面の文字
  hostScreen(terminal: string): { ok: true; screen: string } | HostFailure;
  // hostKeys・hostSend が、人の打鍵が途切れるのを host の側で待つか。待たない host では、中核の送る関数
  // （lib/agent/draft-send.ts）が入力欄の変化を見て自分で待つ
  sendWaitsForTyping: boolean;
  // thread の終了と許可待ちを、thread を起動した terminal（coordinator）に host が自分で知らせるか。知らせない host では、
  // 見張りの監視の部品（monitor/src/parent-notes/）が知らせる
  notifiesParent: boolean;
  // キーを押す。sendWaitsForTyping が true の host は、人が打っている途中なら少し途切れるのを待ってから押す
  hostKeys(terminal: string, key: string): HostDone;
  // 本文を入力欄に入れて Enter を押す。sendWaitsForTyping が true の host は、人の書きかけがあれば、最後の打鍵から
  // DRAFT_WAIT_SEC 秒（lib/agent/draft-send.ts）まで待つ。wait を渡すと、送ったターンが終わるのをその秒数まで待つ。
  // 許可の確認などで止まっている（blocked）相手に送らないのは、呼び出し側（中核の送る関数）が確かめる。
  // 本文は包まずにそのまま届ける。送り手の印が要る本文は、呼び出し側が sender-mark.ts の signedBy で包んでから渡す
  hostSend(terminal: string, text: string, wait?: number): HostDone;
  // agent が作業を終えるか止まるまで、<秒> を上限に待つ
  hostWait(terminal: string, seconds: number): HostDone;
  // thread の agent を、呼び出し元の terminal が終わっても残る terminal で起動し、番号を返す。会話の id の印を付ける。
  // 失敗したら host の出力を返す。失敗を返しても terminal は作られていることがある（hostFind で探せる）
  hostLaunch(cwd: string, session: string, argv: string[]): { ok: true; address: string } | { ok: false; output: string };
  // 会話の id の印が付いた、動いている terminal の番号
  hostFind(session: string): { ok: true; addresses: string[] } | HostFailure;
  // 裏で動かす補助（見張りなど）を、呼び出し元の terminal と一緒に終わる子として起動する。終わっても呼び出し元に知らせない。
  // rm なら、終わった後に terminal を残さない
  hostRunChild(cwd: string, argv: string[], rm?: boolean): HostDone;
  // 渡した terminal のうち動いているものの様子。1 つも動いていなければ []。一覧に出てから読むまでに無くなった terminal は出さない。
  // 渡した terminal が 1 つも無ければ host に問い合わせない。全体で timeoutMs を過ぎたら、いま動いている host のコマンドを
  // 止めて失敗を返す。失敗の理由は host のコマンドが stderr に出したもので、うまくいったときの stderr はどこにも出さない。
  // host のコマンドを起動できない・出力を読めないときは、失敗を返さずに投げる（呼び出し側は reject も host から読めなかった失敗として扱う）
  hostTerminals(addresses: string[], timeoutMs: number): Promise<TerminalsRead>;
  // host の terminal 全部の様子を、変わるたびに onChange に渡す。最初の 1 回は起動した時点の全部。終わらずに流し続け、
  // host から受けられなくなったら done が終了コードと理由で終わる。状態の変化は host から流れてくるものを受けるので、何も変わらない
  // 間は host に問い合わせない。host のコマンドの stderr は 1 行ずつそのまま stderr に出し、最後の 1 行を理由にする。
  // stop は host のコマンドを止める。host のコマンドを起動できなければ、done は終了コードで終わらずに reject する
  hostEvents(onChange: (terminals: ListTerminal[]) => void): { done: Promise<{ code: number; reason: string }>; stop(): void };
  // terminal の画面を user に見せて操作できるようにする。host によっては画面をこの terminal に出して user が離れるまで戻らず、
  // host によっては user の前の画面をその terminal に切り替えてすぐ戻る
  hostAttach(terminal: string): HostDone;
  // thread の画面を user の前から下げ、プログラムは動かしたままにする。持たない host もある
  hostHide?(terminal: string): HostDone;
  // このプロセスの terminal が host の中のどこにあるか（host が複数の画面の単位〈ウィンドウなど〉を持つとき、その単位）。
  // open が project.json の hostPlace に記録する。分からなければ null。持たない host もある
  hostPlace?(): string | null;
  // この project の場所（open が記録した hostPlace）を渡し、以後の host のコマンドをその場所に当てさせる。null は場所を忘れる。
  // 持たない host もある
  usePlace?(place: string | null): void;
  // usePlace で渡した場所が host にもう無ければ（閉じた・host を起動し直して変わった）、host が出した理由を返す。場所を渡していない、
  // 場所がある、確かめられなかったときは null。場所が無いと、その場所に当てる host のコマンドはどれも失敗し、terminal の
  // 「無い」とも「読めない」とも違う戻し方が要るので、断る呼び出し元が理由を見分けるのに使う。持たない host もある
  hostPlaceMissing?(): string | null;
  // 中のプログラムを終わらせる。stdout に "ignore" を渡すと host の出力を捨てる
  hostKill(terminal: string, stdout?: "inherit" | "ignore"): HostDone;
  // terminal の中のプログラムを終わらせる。止めたのは coordinator として扱い、host が親に知らせを出すなら出させない。
  // 失敗したら host の出力を返す。coordinator が空（project に記録が無い）なら、このコマンドの環境のまま止める
  hostKillQuietly(terminal: string, coordinator: string): HostCaptured;
  // 終わった terminal を消し、失敗したら host の出力を返す
  hostRemoveCaptured(terminal: string): HostCaptured;
  // 報告の印（report-mark.ts の setCurrentReport・clearCurrentReport）の写しを、host の画面が読めるように terminal に付ける。
  // status と時刻を省くと消す。正本は thread のフォルダのファイルで、報告済みかの判定には写しを使わない。
  // 写しを読むのは、thread のフォルダを見ずに terminal だけを並べる画面と、threads/ を読み直すきっかけに時刻の変化を見る一覧
  // （state.js の signatureOf）。読み直した一覧が前の印を読まないよう、印のファイルを変えてから呼ぶ
  hostShowReport(terminal: string, status?: string, at?: string): HostDone;
  // coordinator の隣に thread の一覧を開き、開いた pane の番号を返す。開かなかった・開けなかったら理由を stderr に出して null。
  // previousPane は前に開いた一覧の pane（無ければ空）で、残っていると 2 枚になるので閉じさせる。持たない host もある
  hostOpenList?(projectDir: string, coordinator: string, previousPane: string): string | null;
  // project の進み具合のタブを開き、終了コードを返す。開く先が無いだけなら理由を stderr に出して 0。name は project の名前。
  // 持たない host もある
  hostOpenOverview?(projectDir: string, name: string): number;
};

let selected: HostDriver | null = null;

// 登録の順に detect を聞き、最初に当たった実装の名前。どれも当たらなければ登録の先頭（host の terminal の外で動くコマンド
// 〈coordinator の Bash から呼ぶ cleanup など〉は、これまでどおり先頭の実装を使う）
export function detectedHostName(): string {
  const entries = registeredEntries(REGISTRY);
  const hit = entries.find((entry) => loadRegistered<HostDriver>(REGISTRY, entry.name).detect());
  return (hit ?? entries[0]).name;
}

// 名前の実装を、このプロセスの host にする。前に選んだ実装があれば置き換える。読み込んだ実装は同じ module が使い回されるので、
// 前に渡した project の場所を持ち越させない
export function useHost(name: string): void {
  selected = loadRegistered<HostDriver>(REGISTRY, name);
  selected.usePlace?.(null);
}

// project.json の host（open が記録した登録の名前）の実装を、このプロセスの host にし、その名前を返す。欄が無ければ登録の先頭
// （host の欄ができる前に開いた project は、そのとき先頭だった実装で開いている）。登録に無い名前は、ほかの実装に倒さずに投げる。
// open が記録した hostPlace があれば、その実装に渡す（空文字列も場所の 1 つなので渡す）
export function useHostOf(projectDir: string): string {
  const file = `${projectDir}/project.json`;
  const config = readProjectConfig(file);
  const { host, hostPlace: place } = config;
  let name: string;
  if (host === undefined) name = registeredEntries(REGISTRY)[0].name;
  else if (typeof host === "string" && host !== "") name = host;
  else throw new Error(`${file} の host が空でない文字列ではありません: ${JSON.stringify(host)}`);
  if (place !== undefined && typeof place !== "string") throw new Error(`${file} の hostPlace が文字列ではありません: ${JSON.stringify(place)}`);
  useHost(name);
  if (place !== undefined) driver().usePlace?.(place);
  return name;
}

function driver(): HostDriver {
  selected ??= loadRegistered<HostDriver>(REGISTRY, detectedHostName());
  return selected;
}

export function hostName(): string {
  return driver().hostName();
}

export function hostStopCommand(terminal: string): string {
  return driver().hostStopCommand(terminal);
}

export function hostFindCommand(session: string): string {
  return driver().hostFindCommand(session);
}

export function hostSelf(): string | null {
  return driver().hostSelf();
}

export function hostGet(terminal: string, stderr?: "inherit" | "ignore"): { ok: true; json: string } | HostFailure {
  return driver().hostGet(terminal, stderr);
}

export function hostStatus(terminal: string): { ok: true; status: string } | HostFailure {
  return driver().hostStatus(terminal);
}

export function hostScreen(terminal: string): { ok: true; screen: string } | HostFailure {
  return driver().hostScreen(terminal);
}

export function hostSendWaitsForTyping(): boolean {
  return driver().sendWaitsForTyping;
}

export function hostNotifiesParent(): boolean {
  return driver().notifiesParent;
}

export function hostKeys(terminal: string, key: string): HostDone {
  return driver().hostKeys(terminal, key);
}

export function hostSend(terminal: string, text: string, wait?: number): HostDone {
  return driver().hostSend(terminal, text, wait);
}

export function hostWait(terminal: string, seconds: number): HostDone {
  return driver().hostWait(terminal, seconds);
}

export function hostLaunch(cwd: string, session: string, argv: string[]): { ok: true; address: string } | { ok: false; output: string } {
  return driver().hostLaunch(cwd, session, argv);
}

export function hostFind(session: string): { ok: true; addresses: string[] } | HostFailure {
  return driver().hostFind(session);
}

export function hostRunChild(cwd: string, argv: string[], rm?: boolean): HostDone {
  return driver().hostRunChild(cwd, argv, rm);
}

export function hostTerminals(addresses: string[], timeoutMs: number): Promise<TerminalsRead> {
  return driver().hostTerminals(addresses, timeoutMs);
}

export function hostEvents(onChange: (terminals: ListTerminal[]) => void): { done: Promise<{ code: number; reason: string }>; stop(): void } {
  return driver().hostEvents(onChange);
}

export function hostAttach(terminal: string): HostDone {
  return driver().hostAttach(terminal);
}

export function hostKill(terminal: string, stdout?: "inherit" | "ignore"): HostDone {
  return driver().hostKill(terminal, stdout);
}

export function hostKillQuietly(terminal: string, coordinator: string): HostCaptured {
  return driver().hostKillQuietly(terminal, coordinator);
}

export function hostRemoveCaptured(terminal: string): HostCaptured {
  return driver().hostRemoveCaptured(terminal);
}

export function hostShowReport(terminal: string, status?: string, at?: string): HostDone {
  return driver().hostShowReport(terminal, status, at);
}

export function hostOpenList(projectDir: string, coordinator: string, previousPane: string): string | null {
  const host = driver();
  if (host.hostOpenList === undefined) {
    console.error(`この host（${host.hostName()}）では thread の一覧を開きません`);
    return null;
  }
  return host.hostOpenList(projectDir, coordinator, previousPane);
}

export function hostHide(terminal: string): HostDone {
  const host = driver();
  if (host.hostHide === undefined) {
    console.error(`この host（${host.hostName()}）では thread の画面を隠しません`);
    return { ok: false, code: 1 };
  }
  return host.hostHide(terminal);
}

export function hostPlace(): string | null {
  return driver().hostPlace?.() ?? null;
}

export function hostPlaceMissing(): string | null {
  return driver().hostPlaceMissing?.() ?? null;
}

export function hostOpenOverview(projectDir: string, name: string): number {
  const host = driver();
  if (host.hostOpenOverview === undefined) {
    console.error(`この host（${host.hostName()}）では進み具合のタブを開きません（取り直した結果は ${projectDir}/umbrella/status.json）`);
    return 0;
  }
  return host.hostOpenOverview(projectDir, name);
}
