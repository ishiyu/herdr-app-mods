// thread の終了と許可待ちを coordinator に知らせる部品。中核の見張り（core/src/bin/watch.ts）が monitor/monitors.json の登録から
// 読み込み、周期ごとに回す。hc は thread の終了・許可待ちを起動元の terminal（coordinator）に自分で知らせるが、Tern には pane の
// 親子の仕組みが無く、誰も知らせない。host の約束の notifiesParent が false の host でだけ、ここが代わりに知らせる（host の名前では分けない）。
//
// thread の terminal の様子は host の約束の hostTerminals で 1 周期に 1 回まとめて読む。周期（60 秒）ごとに読むので、許可待ちは
// 見つけた周期に 1 回だけ知らせ、周期の間に始まって終わった許可待ちは知らせない。終了の知らせも最大で 1 周期遅れる。
// 見た様子はプロセスの中に覚えるだけで、ファイルに置かない。見張りが入れ替わる（coordinator を開き直す）と忘れ、続いている
// 許可待ちは新しい見張りがもう 1 回知らせ、見張りが無い間に終わった thread は知らせない（動いているのを一度も見ていない thread の
// 終了は知らせないため。coordinator を開き直すたびに、前に終わった thread をまとめて知らせないように）。
//
// local projects が自分で止めた thread（片付け・引き継ぎ・Chrome の再開。thread のフォルダの stopping の印がその terminal）と、
// 引き継いだ thread（thread.json の supersededBy）の終了は知らせない。hc で、親の terminal から止めた子が exited を知らせないのと同じ
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { TerminalsRead } from "../../../core/src/lib/host.ts";
import type { Monitor, MonitorTick } from "../../../core/src/lib/monitor.ts";
import {
  hostNotifiesParent,
  hostTerminals,
  jqRawOrEmpty,
  readProjectConfig,
  readyCoordinator,
  sendKeepingDraft,
  stoppingTerminalOf,
  threadFilesNamed,
} from "../../../core/src/lib/monitor-api.ts";

// thread の terminal の様子を読む上限（ミリ秒）。見張りの周期（60 秒）より十分短くし、host が返らなくても次の周期を遅らせない
const READ_TIMEOUT_MS = 10000;

// 単体テストが、host の答え・様子の読み取り・coordinator の確かめ・送信を差し替えるため
export type ParentNotesDeps = {
  notifiesParent: () => boolean;
  terminals: (addresses: string[], timeoutMs: number) => Promise<TerminalsRead>;
  readyCoordinator: (projectDir: string) => string | null;
  send: (coordinator: string, text: string) => boolean;
};

// thread（id と terminal の組）ごとに覚える様子。live を見たか、いまの許可待ちを知らせたか、終了を知らせたか
type Seen = { live: boolean; blockedNoted: boolean; exitNoted: boolean };

type Watched = { id: string; dir: string; terminal: string; key: string };

const lastName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const exitedText = (id: string, terminal: string): string =>
  `[thread ${id} exited] thread の terminal（${terminal}）が終わりました。local projects の片付け・引き継ぎで止めたものではありません（user が thread の画面で止めたか、異常終了）。どの thread が止まったかを 1 文で user に伝えてください。`;

const blockedText = (id: string): string =>
  `[thread ${id} blocked] thread が許可の確認で止まっています。許可の確認には user が thread の画面で答えます。user に伝えず、thread の画面も読みに行かず、「.」だけを返してターンを終えてください。`;

// 見る thread。terminal があり、引き継いでおらず、local projects が止めた印がその terminal でないもの。threads/.deleted/ は入らない。
// 読めない thread.json は飛ばして stderr に出す
function watchedThreads(projectDir: string): Watched[] {
  const watched: Watched[] = [];
  for (const file of threadFilesNamed(projectDir, "thread.json")) {
    const dir = dirname(file);
    let terminal: string;
    let supersededBy: string;
    try {
      const thread = readProjectConfig(file);
      terminal = jqRawOrEmpty(thread.terminal);
      supersededBy = jqRawOrEmpty(thread.supersededBy);
    } catch {
      console.error(`${file} を読めません`);
      continue;
    }
    if (terminal === "" || supersededBy !== "" || stoppingTerminalOf(dir) === terminal) continue;
    const id = lastName(dir);
    watched.push({ id, dir, terminal, key: `${id} ${terminal}` });
  }
  return watched;
}

// 周期ごとの確かめを作る。覚える様子は、作った確かめごとに持つ
export function parentNotesCheck(deps: ParentNotesDeps): (tick: MonitorTick) => Promise<void> {
  const seen = new Map<string, Seen>();
  return async ({ projectDir, inCharge }) => {
    // hc のように host が自分で知らせるなら、二重にしないよう何もしない（host のコマンドも起動しない）
    if (deps.notifiesParent()) return;
    const watched = watchedThreads(projectDir);
    if (watched.length === 0) {
      seen.clear();
      return;
    }
    const read = await deps.terminals(
      watched.map((thread) => thread.terminal),
      READ_TIMEOUT_MS,
    );
    if (!read.ok) {
      console.error(`thread の terminal の様子を読めませんでした（次の周期で見直します）: ${read.reason}`);
      return;
    }
    const keys = new Set(watched.map((thread) => thread.key));
    for (const key of seen.keys()) if (!keys.has(key)) seen.delete(key);

    const pending: { thread: Watched; kind: "exited" | "blocked"; state: Seen }[] = [];
    for (const thread of watched) {
      const state = seen.get(thread.key) ?? { live: false, blockedNoted: false, exitNoted: false };
      seen.set(thread.key, state);
      const terminal = read.terminals.find((t) => t.address === thread.terminal);
      if (terminal !== undefined && terminal.state === "live") {
        state.live = true;
        if (terminal.status !== "blocked") state.blockedNoted = false;
        else if (!state.blockedNoted) pending.push({ thread, kind: "blocked", state });
      } else if (state.live && !state.exitNoted) {
        pending.push({ thread, kind: "exited", state });
      }
    }
    if (pending.length === 0) return;
    const coordinator = deps.readyCoordinator(projectDir);
    if (coordinator === null) return;
    for (const { thread, kind, state } of pending) {
      // 1 件送るのに数十秒かかることがある（書きかけを待つ）。その間に新しい見張りに替わっていたら、残りはそちらに任せる
      if (!inCharge()) return;
      if (kind === "exited") {
        // 様子を読んだ後に片付けが止めて threads/.deleted/ へ移した thread を、予期しない終了と知らせない
        if (stoppingTerminalOf(thread.dir) === thread.terminal || !existsSync(`${thread.dir}/thread.json`)) continue;
        if (!deps.send(coordinator, exitedText(thread.id, thread.terminal))) {
          console.error(`${thread.id} の終了を coordinator に送れませんでした。次の見張りで送り直します`);
          continue;
        }
        state.exitNoted = true;
      } else {
        if (!deps.send(coordinator, blockedText(thread.id))) {
          console.error(`${thread.id} の許可待ちを coordinator に送れませんでした。次の見張りで送り直します`);
          continue;
        }
        state.blockedNoted = true;
      }
    }
  };
}

export default {
  checks: [
    {
      name: "checkParentNotes",
      run: parentNotesCheck({ notifiesParent: hostNotifiesParent, terminals: hostTerminals, readyCoordinator, send: sendKeepingDraft }),
    },
  ],
} satisfies Monitor;
