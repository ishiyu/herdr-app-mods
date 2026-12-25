// thread の claude を host の terminal で起動し、最初のターンが始まったことを確かめる。start と message の再開が使う。
// 何を起動するか（argv と --settings）は agent の層（agent/src/claude/launch.ts）が組み立てる
import { readFileSync, rmSync, statSync } from "node:fs";
import {
  agentLaunchEnvOf,
  agentTerms,
  agentWithSessionIn,
  inputBoxHolds,
  rememberThreadSkillNames,
  screenOf,
  threadEffort,
  threadLaunchArgv,
  threadLaunchSettings,
  threadSkillNamesSeenFile,
  transcriptOf,
  turnProgressAfter,
  withThreadSkills,
  type TurnProgress,
} from "./agent/agent.ts";
import { hostFind, hostFindCommand, hostGet, hostKeys, hostKill, hostLaunch, hostName, hostStatus, hostStopCommand } from "./host.ts";
import { jqField, jqRawOrEmpty } from "./jq.ts";
import { otelResourceAttributes } from "./otel.ts";
import { readProjectConfig } from "./project-config.ts";
import { clearCurrentReport, INPUT_ID_FILE, INPUT_SIZE_FILE } from "./report-mark.ts";
import { sleepSeconds } from "./sleep.ts";

// 最初のメッセージが会話の記録に入ってから、API への送信が記録に入らないまま、取り消しを疑うまでの秒数。平常時は 1 秒以内に入る（t044）
export const TURN_START_WAIT_SEC = 5;
// API に送る前に取り消されて入力欄に戻った最初のメッセージを、Enter で送り直す回数の上限
export const TURN_RESEND_MAX = 2;
// hostLaunch が失敗を返した後に、作られた terminal を探す回数（1 秒おき）
export const UNCONFIRMED_LAUNCH_TRIES = 5;

// その会話の claude が前面で動いている terminal の番号。会話の id の印で探す。印は claude が終わってシェルが残った terminal にも
// 残るので、前面で会話の id を渡された claude が動いているか（agentWithSessionIn）も見る。host から読めなければ null
export function terminalsOfSession(session: string): string[] | null {
  const listed = hostFind(session);
  if (!listed.ok) return null;
  const found: string[] = [];
  for (const address of listed.addresses) {
    if (address === "") continue;
    const got = hostGet(address, "ignore");
    if (!got.ok) {
      // not_found（3）は探した後に消えた
      if (got.code === 3) continue;
      return null;
    }
    let terminal: unknown;
    try {
      terminal = JSON.parse(got.json);
    } catch {
      return null;
    }
    if (agentWithSessionIn(terminal, session)) found.push(jqRawOrEmpty((terminal as { address?: unknown }).address));
  }
  return found;
}

// hostLaunch が失敗を返しても、terminal は作られていることがある。残すと、呼び出し側（start）が起動できなかったものとして扱うので、
// 記録に無い claude が thread のフォルダで動き続ける（mail-notify の t164 の terminal t216）。会話の id の印で探して止め、
// 何が起きたかと coordinator の対応を stderr に出す
export function stopUnconfirmedLaunch(session: string, runOut: string): void {
  let found: string[] = [];
  for (let attempt = 1; attempt <= UNCONFIRMED_LAUNCH_TRIES; attempt++) {
    found = terminalsOfSession(session) ?? [];
    if (found.length > 0) break;
    sleepSeconds(1);
  }
  const stopped: string[] = [];
  const unstopped: string[] = [];
  for (const address of found) (hostKill(address, "ignore").ok ? stopped : unstopped).push(address);
  console.error(`${hostName()} が thread の ${agentTerms.name} の起動に失敗したと返しました（${runOut || "出力なし"}）。`);
  if (unstopped.length > 0) {
    console.error(
      `それでも作られた terminal（${unstopped.join(" ")}）を止められませんでした。thread を起動できていません。止めてよいかを user に聞き、よければ ${unstopped.map((address) => hostStopCommand(address)).join("、")} で止めてから起動し直してください。`,
    );
  } else if (stopped.length > 0) {
    console.error(`それでも作られていた terminal（${stopped.join(" ")}）を止めました。thread を起動できていないので、同じコマンドで起動し直してください。`);
  } else if (terminalsOfSession(session) === null) {
    console.error(
      `作られた terminal が残っていないかを ${hostName()} から確かめられませんでした。thread を起動できていません。${hostFindCommand(session)} で残っていないかを確かめ、残っていれば止めてよいかを user に聞いてから起動し直してください。`,
    );
  } else {
    console.error("terminal は作られていませんでした。thread を起動できていないので、同じコマンドで起動し直してください。");
  }
}

export type LaunchOptions = {
  // thread のフォルダ（<project>/threads/<id>）
  dir: string;
  // 中核の bin のフォルダ。許可の規則・hook・plugin のパスを作る
  bin: string;
  model: string;
  // Claude in Chrome を有効にするか
  chrome: boolean;
  // 常駐の形（start の --lean）
  lean: boolean;
  // terminal の表示名
  display: string;
  // 最初のメッセージ
  message: string;
  // 会話の id
  session: string;
  // 会話の id の会話を再開するか（message）。でなければ会話の id で新しい会話を始める（start）
  resume: boolean;
};

// thread の claude を host の terminal で起動し、terminal の番号を返す。起動できなければ、理由と coordinator の対応を stderr に出して null。
// 成功は、会話の記録で、最初のメッセージの後に API への送信か応答が書かれたこと（ターンが始まったこと）で判定する。hc の状態の通知や
// メッセージの記録だけでは判定しない。claude は API に送る前にターンが取り消されると、メッセージを会話から外して入力欄に戻し、何もせずに
// 待つ（t044 の 2 件は起動直後の取り消しで、通知もメッセージの記録も取り消しの前に済んでいた）。取り消しを見つけたら、入力欄に本文が
// 戻っていることを確かめて Enter で送り直す（TURN_RESEND_MAX 回まで。user が手で戻したのと同じ操作で、会話の id も terminal も
// 変わらない）。入力欄が本文でなければ押さない（人の書きかけを送らない）。API への送信が記録に入った後、応答が返る前に取り消された
// ときも入力欄に戻るが、記録に印が残らないのでここでは拾えない（t048 の試験で再現。見張り（bin/watch）の stalled の知らせが拾う）。
// 起動から 60 秒たってもターンが始まらなければ（信頼確認などのダイアログで止まった・送り直しても取り消される）、terminal を終わらせて
// 失敗する。hc はダイアログでの止まり方を blocked として知らせない。hc の状態の通知は、ターンが始まった後の警告にだけ使う。claude は
// 起動時の問い合わせに terminal の返事が間に合わないと、その会話のあいだ通知を出さない（#8）。
// 途中で投げた失敗（hc・sleep を起動できない、thread のフォルダのファイルを消せないなど）も null にする。呼び出し側（start・message）が
// 起動できなかったときの後始末を 1 つの経路で行えるようにするため。起動した後に投げたら、記録に無い claude を残さないよう止める
// （mail-notify の t164 と同じ理由）
export function launchThread(o: LaunchOptions): string | null {
  const started: { address: string | null } = { address: null };
  try {
    return launchThreadSteps(o, started);
  } catch (e) {
    console.error((e as Error).message);
    if (started.address === null) {
      console.error(`thread の ${agentTerms.name} を起動できていません。上の理由を user に見せて判断を仰いでください。同じコマンドを繰り返さないでください。`);
      return null;
    }
    let killed = false;
    try {
      killed = hostKill(started.address, "ignore").ok;
    } catch (killError) {
      console.error((killError as Error).message);
    }
    console.error(
      killed
        ? `thread の ${agentTerms.name}（terminal ${started.address}）を起動した後に上の理由で失敗したので終わらせました。thread の ${agentTerms.name} を起動できていません。上の理由を user に見せて判断を仰いでください。同じコマンドを繰り返さないでください。`
        : `thread の ${agentTerms.name}（terminal ${started.address}）を起動した後に上の理由で失敗し、terminal を止められませんでした。thread を起動できていません。止めてよいかを user に聞き、よければ ${hostStopCommand(started.address)} で止めてから起動し直してください。`,
    );
    return null;
  }
}

function launchThreadSteps(o: LaunchOptions, started: { address: string | null }): string | null {
  const effort = threadEffort(o.model);
  const project = o.dir.slice(0, o.dir.lastIndexOf("/threads/"));
  let settings: Record<string, unknown> | null;
  let configEnv: string[];
  let offset = 0;
  try {
    configEnv = agentLaunchEnvOf(project);
    // project の threadConnectors（bin/connectors が書く）が false なら、claude.ai の connector（Datadog・Slack・Claude Docs など）を
    // 切る。使わない project でも、遅延ツールの名前の一覧（Datadog だけで約 500 件）と MCP の指示が、thread と subagent の毎回の入力に
    // 載る。欄が無ければ切らない（欄ができる前に作った project。bin/open が新しく作る project は false から始まる）
    const connectorsOff = readProjectConfig(`${project}/project.json`).threadConnectors === false;
    // thread が報告に使う report だけを許可する
    settings = threadLaunchSettings({
      bin: o.bin,
      allowedCommands: ["report"],
      otelAttributes: otelResourceAttributes(project, `local_projects.thread=${o.dir.slice(o.dir.lastIndexOf("/") + 1)}`),
      connectorsOff,
    });
    // --resume では記録に追記されるので、起動前の大きさより後ろだけを見る
    const transcript = transcriptOf(o.session);
    if (transcript !== null) offset = statSync(transcript).size;
  } catch (e) {
    console.error((e as Error).message);
    return null;
  }
  // 説明を残すと決めた skill のほかは、説明を一覧から外す（coordinator は open が別の一覧で外す）
  settings = withThreadSkills(settings, o.dir);
  if (settings === null) return null;
  // 再開では、同じ会話を 2 つの claude で動かさない。start は会話の id を新しく作るので確かめない
  if (o.resume) {
    const running = terminalsOfSession(o.session);
    if (running === null) {
      console.error(`同じ会話の ${agentTerms.name} が動いていないかを ${hostName()} から確かめられなかったので、thread の ${agentTerms.name} を起動していません。少し待って同じコマンドを繰り返してください。`);
      return null;
    }
    if (running.length > 0) {
      // 記録の terminal で動いているのに再開に来たのは、isAgentWith が起動引数の prompt のパスを実体でも一致と見なかったとき
      let recorded: string;
      try {
        recorded = jqRawOrEmpty(jqField(JSON.parse(readFileSync(`${o.dir}/thread.json`, "utf8")), "terminal"));
      } catch (e) {
        console.error((e as Error).message);
        return null;
      }
      if (running.join("\n") === recorded) {
        console.error(
          `この thread の会話（${o.session}）の ${agentTerms.name} は thread.json の terminal（${recorded}）で動いていますが、起動引数の prompt のパスがこの thread の prompt（${o.dir}/system-prompt.md）と実体で一致しないので（thread のフォルダを移したか、置き場への symlink を外した）、動いている thread とみなせませんでした。もう 1 本は起動していません。user に伝えて判断を仰いでください。`,
        );
      } else {
        console.error(
          `この thread の会話（${o.session}）の ${agentTerms.name} が、thread.json に記録の無い terminal（${running.join(" ")}）で動いているので、もう 1 本は起動していません。user に伝えて判断を仰いでください。`,
        );
      }
      return null;
    }
  }
  // 再開では、前の terminal で受けた入力と報告の印を持ち越さない。hook が動く前の一覧に前の報告を出さないよう、起動の前に消す
  clearCurrentReport(o.dir);
  rmSync(`${o.dir}/${INPUT_ID_FILE}`, { force: true });
  rmSync(`${o.dir}/${INPUT_SIZE_FILE}`, { force: true });
  const launched = hostLaunch(
    o.dir,
    o.session,
    threadLaunchArgv({
      configEnv,
      model: o.model,
      effort,
      chrome: o.chrome,
      lean: o.lean,
      display: o.display,
      promptFile: `${o.dir}/system-prompt.md`,
      settings,
      session: o.session,
      resume: o.resume,
      message: o.message,
    }),
  );
  if (!launched.ok) {
    stopUnconfirmedLaunch(o.session, launched.output);
    return null;
  }
  const address = launched.address;
  started.address = address;
  let notified = false;
  let progress: TurnProgress = "none";
  let receivedAt: number | null = null;
  let checkAt = 0;
  let resent = 0;
  let reason = "";
  // 待ちは hc がテンプレートの起動で準備を待つ 60 秒に合わせる。時刻でなく回数で数える
  for (let i = 1; i <= 60; i++) {
    const status = hostStatus(address);
    const read = status.ok ? turnProgressAfter(o.session, offset) : null;
    if (!status.ok || read === null) {
      reason = `thread の ${agentTerms.name}（terminal ${address}）の状態か会話の記録を読めなかったので終わらせました。`;
      break;
    }
    if (status.status !== "") notified = true;
    progress = read;
    if (progress !== "none" && receivedAt === null) receivedAt = i;
    if (progress === "started") {
      // 通知はメッセージの記録とほぼ同時に来るので、記録から少し待っても来なければ、この会話では来ないとみなす
      if (notified || i - (receivedAt as number) >= 5) break;
    } else if (progress === "received" && i - (receivedAt as number) >= TURN_START_WAIT_SEC && i >= checkAt) {
      const screen = screenOf(address);
      if (screen !== null && inputBoxHolds(screen, o.message)) {
        if (resent >= TURN_RESEND_MAX) {
          reason = `thread の ${agentTerms.name} の最初のターンが、Enter で ${TURN_RESEND_MAX} 回送り直しても API に送られる前に取り消され、本文が入力欄に戻ったので終わらせました。`;
          break;
        }
        if (!hostKeys(address, "enter").ok) {
          reason = `thread の ${agentTerms.name} の最初のターンが API に送られる前に取り消され、入力欄に戻った本文を送り直せなかったので終わらせました。`;
          break;
        }
        resent++;
        console.error(`thread の ${agentTerms.name} の最初のターンが API に送られる前に取り消され、本文が入力欄に戻っていたので、Enter で送り直しました（${resent} 回目）。`);
        checkAt = i + TURN_START_WAIT_SEC;
      }
    }
    sleepSeconds(1);
  }
  // 失敗・警告の出力には coordinator の取るべき対応を書く。coordinator の prompt は「出力に書かれた対応に従う」とだけ持つ
  if (reason === "" && progress === "started") {
    if (resent > 0) console.error("送り直した後にターンが始まったので、対応は要りません。");
    if (!notified) {
      console.error(
        `thread の ${agentTerms.name} は最初のメッセージを受け取って動いていますが、${hostName()} に状態を通知していません（この会話のあいだ通知しません）。許可の確認で止まっても ${hostName()} は知らせず、sidebar の「Needs you」・macOS の通知にも出ず、一覧では最初の報告まで「未報告」と出ます。このことを user に 1 行で伝えてください（thread は動いているので、ほかの対応は要りません）。`,
      );
    }
    // skill の一覧はメッセージの後、API への送信の前に記録に書かれるので、ターンが始まった時点で読める
    // ターンが始まった thread は止めないので、ここで投げた失敗は launchThread の後始末に回さず、足せなかったことにする
    let remembered = false;
    try {
      remembered = rememberThreadSkillNames(o.session, offset);
    } catch (e) {
      console.error((e as Error).message);
    }
    if (!remembered) {
      console.error(
        `thread は動いていますが、会話の記録の skill の名前を ${threadSkillNamesSeenFile()} に足せませんでした（足せないままだと、${agentTerms.product} の組み込みの skill が次の thread でも説明つきで載ります）。このことを user に 1 行で伝えてください（thread への対応は要りません）。`,
      );
    }
    return address;
  }
  if (reason === "" && progress === "received") {
    reason = `thread の ${agentTerms.name} は最初のメッセージを受け取りましたが、起動後 60 秒たってもターンが始まらない（API への送信が会話の記録に入らない）ので終わらせました。`;
  } else if (reason === "") {
    reason = `thread の ${agentTerms.name} が起動後 60 秒たっても、最初のメッセージが会話の記録に入っていないので終わらせました（信頼確認などのダイアログで止まっていた可能性があります）。`;
  }
  const screen = screenOf(address) ?? "";
  hostKill(address, "ignore");
  console.error(`${reason} 最後の画面:`);
  console.error(screen);
  console.error(`thread の ${agentTerms.name} を起動できていません。上の理由と画面を user に見せて判断を仰いでください。同じコマンドを繰り返さないでください。`);
  return null;
}
