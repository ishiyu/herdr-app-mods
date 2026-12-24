// thread の claude を host の terminal で起動し、最初のターンが始まったことを確かめる。start と message の再開が使う。
// PINNED_OPUS_MODEL・UNUSED_TOOLS は coordinator の起動（open.ts）も使う
import { readFileSync, rmSync, statSync } from "node:fs";
import { claudeConfigDirOf } from "./claude-config.ts";
import { inputBoxOf, screenOf, sleepSeconds } from "./claude-terminal.ts";
import { HOST_SESSION_LABEL, hostFind, hostGet, hostKeys, hostKill, hostLaunch, hostStatus } from "./host.ts";
import { jqField, jqRawOrEmpty } from "./jq.ts";
import { otelResourceAttributes } from "./otel.ts";
import { readProjectConfig } from "./project-config.ts";
import { clearCurrentReport, INPUT_ID_FILE, INPUT_SIZE_FILE } from "./report-mark.ts";
import { rememberThreadSkillNames, threadSkillNamesSeenFile, withThreadSkills } from "./skill-overrides.ts";
import { linesContaining, readTranscriptAfter, transcriptOf } from "./transcript.ts";

// coordinator（open）と thread の --settings の env に ANTHROPIC_DEFAULT_OPUS_MODEL として渡す Opus の版。
// --model opus は Claude Code が決める最新の Opus を指すので、版を固定するためにこの env で opus の指す先を差し替える。
// --model と thread.json の model は opus のまま残すので、受け付ける model・effort の組・一覧の表示は変わらない。
// sonnet の thread にも同じ設定を渡すが、この env は opus の指す先だけを変えるので sonnet の版は変わらない。
// model を変えたターンは会話の cache を読めず全体を書き直す（開き直した coordinator・再開した thread の最初のターン）。
// 新しい Opus に戻すときは、この値を変えるか、env の欄ごと消す
export const PINNED_OPUS_MODEL = "claude-opus-5-5";
// coordinator（open）と thread の claude から外す組み込みのツール。coordinator と thread では一度も使われていないのに、定義が
// API 呼び出しのたびの入力に載る。外す前に始めた会話も、再開（--resume・--continue）すると外れる。
// --disallowedTools は可変長の引数で、後ろの位置引数まで飲み込む（thread の最初のメッセージが deny のルールとして読まれ、thread が
// 入力待ちで止まる）ので、渡すときは直後に別のオプションを置く
export const UNUSED_TOOLS = "Workflow,ScheduleWakeup,ReportFindings,ListAgents,ShareOnboardingGuide";
// 常駐の thread（start の --lean）の claude から、UNUSED_TOOLS のほかに外すツール。Skill を外すと skill の一覧も、Agent を外すと
// agent の一覧も載らない。--disable-slash-commands でも skill の一覧は消えるが、画面の /exit まで効かなくなるので使わない。
// Artifact を外すと、claude.ai の connector を残したまま、claude-artifacts の MCP server だけがつながらなくなる（Claude Code は、
// Artifact の deny があるとこの server をつながない）。--strict-mcp-config はほかの MCP server まで切るので使わない
export const LEAN_UNUSED_TOOLS = "Skill,Agent,AskUserQuestion,Artifact";
// 最初のメッセージが会話の記録に入ってから、API への送信が記録に入らないまま、取り消しを疑うまでの秒数。平常時は 1 秒以内に入る（t044）
export const TURN_START_WAIT_SEC = 5;
// API に送る前に取り消されて入力欄に戻った最初のメッセージを、Enter で送り直す回数の上限
export const TURN_RESEND_MAX = 2;
// hostLaunch が失敗を返した後に、作られた terminal を探す回数（1 秒おき）
export const UNCONFIRMED_LAUNCH_TRIES = 5;

// thread の claude に渡す effort（reasoning effort）。model ごとに決めた組で、start も message の再開も同じ値を使う。claude は --resume で
// effort を引き継がない（渡さないと既定に戻る）ので、再開のたびに渡す。知らない model なら投げる
export function threadEffort(model: string): string {
  if (model === "opus" || model === "sonnet") return "high";
  throw new Error(`thread の effort を決められない model です: ${model}`);
}

// その会話の claude が前面で動いている terminal の番号。会話の id の印で探す。印は claude が終わってシェルが残った terminal にも
// 残るので、前面の argv も見る。host から読めなければ null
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
    const t = terminal as { state?: unknown; address?: unknown; foreground?: { argv?: unknown } | null } | null;
    const argv = Array.isArray(t?.foreground?.argv) ? (t.foreground.argv as unknown[]) : [];
    const first = typeof argv[0] === "string" ? argv[0] : "";
    if (t?.state === "live" && first.slice(first.lastIndexOf("/") + 1) === "claude" && argv.includes(session)) {
      found.push(jqRawOrEmpty(t.address));
    }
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
  console.error(`hc が thread の claude の起動に失敗したと返しました（${runOut || "出力なし"}）。`);
  if (unstopped.length > 0) {
    console.error(
      `それでも作られた terminal（${unstopped.join(" ")}）を止められませんでした。thread を起動できていません。止めてよいかを user に聞き、よければ hc kill で止めてから起動し直してください。`,
    );
  } else if (stopped.length > 0) {
    console.error(`それでも作られていた terminal（${stopped.join(" ")}）を止めました。thread を起動できていないので、同じコマンドで起動し直してください。`);
  } else if (terminalsOfSession(session) === null) {
    console.error(
      `作られた terminal が残っていないかを hc から確かめられませんでした。thread を起動できていません。hc ls --label ${HOST_SESSION_LABEL}=${session} で残っていないかを確かめ、残っていれば止めてよいかを user に聞いてから起動し直してください。`,
    );
  } else {
    console.error("terminal は作られていませんでした。thread を起動できていないので、同じコマンドで起動し直してください。");
  }
}

// 会話の記録の、先頭から <バイト数> より後ろ（tail -c +<バイト数 + 1> と同じくバイトで数える）で、最初のメッセージのターンが
// どこまで進んだか。記録を読めなければ null。
//   none      メッセージ（type が user の行）がまだ無い。記録のファイルが無いときも
//   received  メッセージはあるが、その後に API への送信（api-request・api-request-shape）も応答（assistant）も無い
//   started   メッセージの後に API への送信か応答がある
// claude は API に送る前に取り消されたメッセージを会話から外して入力欄に戻すが、記録の user の行は残す（t044）ので、user の行だけでは
// ターンが始まったと言えない。--resume では既存の記録に追記され、メッセージより前にほかの行も書かれるので、大きさの増加では判定しない
export type TurnProgress = "none" | "received" | "started";
export function turnProgressAfter(session: string, offset: number): TurnProgress | null {
  const file = transcriptOf(session);
  if (file === null) return "none";
  let buffer: Buffer;
  try {
    buffer = readTranscriptAfter(file, offset);
  } catch (e) {
    console.error((e as Error).message);
    return null;
  }
  let progress: TurnProgress = "none";
  // 記録には 1 行が数 MB の行（api-request-blob）があるので、見る種類の行だけを取り出してから読む
  const needles = ['"type":"user"', '"type":"assistant"', '"type":"api-request"', '"type":"api-request-shape"'];
  for (const text of linesContaining(buffer, needles)) {
    let line: unknown;
    try {
      line = JSON.parse(text);
    } catch {
      // 書きかけの行は JSON として読めないので飛ばす
      continue;
    }
    if (typeof line !== "object" || line === null || Array.isArray(line)) continue;
    const type = (line as { type?: unknown }).type;
    if (progress === "none" && type === "user") progress = "received";
    else if (progress === "received" && (type === "api-request" || type === "api-request-shape" || type === "assistant")) progress = "started";
  }
  return progress;
}

// 空白を除いた文字列。除くのは IFS の 4 字（空白・タブ・改行・CR）と NBSP（U+00A0。claude は入力欄の「❯」の後ろに置く）だけ
export function withoutSpaces(text: string): string {
  return text.replace(/[ \t\n\r\u00a0]/g, "");
}

// 画面の入力欄に <本文> が入っているか。長い本文は入力欄に末尾の数十行だけが見え、行は画面の幅で折り返されて続きの行は字下げされる。
// だから空白を除いて、入力欄の中身が本文の末尾と一致するかで見る
export function inputBoxHolds(screen: string, message: string): boolean {
  const box = inputBoxOf(screen);
  if (box === null) return false;
  const shown = withoutSpaces(box.startsWith("❯") ? box.slice(1) : box);
  return shown !== "" && withoutSpaces(message).endsWith(shown);
}

// シェルが 1 語として読んで元のパスに戻る文字列（claude が hook の command をシェルに渡すため）。シェルの特別な字と先頭の ~ の前に
// \ を付ける。改行を含むパスは扱わない。ふつうのパス（worktree の = を含む）では bash の printf '%q' と同じ文字列になる
export function shellWord(path: string): string {
  const escaped = path.replace(/[ \t!"#$&'()*;<>?[\\\]^`{|}]/g, "\\$&");
  return escaped.startsWith("~") ? `\\${escaped}` : escaped;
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
  // claude の追加の引数。start は ["--session-id", <会話の id>]、message は ["--resume", <会話の id>]。先頭が --resume なら再開
  extraArgs: string[];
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
      console.error("thread の claude を起動できていません。上の理由を user に見せて判断を仰いでください。同じコマンドを繰り返さないでください。");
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
        ? `thread の claude（terminal ${started.address}）を起動した後に上の理由で失敗したので終わらせました。thread の claude を起動できていません。上の理由を user に見せて判断を仰いでください。同じコマンドを繰り返さないでください。`
        : `thread の claude（terminal ${started.address}）を起動した後に上の理由で失敗し、terminal を止められませんでした。thread を起動できていません。止めてよいかを user に聞き、よければ hc kill ${started.address} で止めてから起動し直してください。`,
    );
    return null;
  }
}

function launchThreadSteps(o: LaunchOptions, started: { address: string | null }): string | null {
  const effort = threadEffort(o.model);
  const project = o.dir.slice(0, o.dir.lastIndexOf("/threads/"));
  const mod = o.bin.slice(0, o.bin.lastIndexOf("/"));
  let settings: Record<string, unknown> | null;
  let configEnv: string[];
  let offset = 0;
  try {
    // project が Claude の設定フォルダ（アカウント）を持つなら、env で CLAUDE_CONFIG_DIR を付けてから claude を exec させる
    // （hc run は呼び出し元の環境変数を子に渡さない）。前面のプロセスは claude になる
    const configDir = claudeConfigDirOf(project);
    configEnv = configDir === "" ? [] : ["env", `CLAUDE_CONFIG_DIR=${configDir}`];
    // project の threadConnectors（bin/connectors が書く）が false なら、claude.ai の connector（Datadog・Slack・Claude Docs など）を
    // 切る。使わない project でも、遅延ツールの名前の一覧（Datadog だけで約 500 件）と MCP の指示が、thread と subagent の毎回の入力に
    // 載る。欄が無ければ切らない（欄ができる前に作った project。bin/open が新しく作る project は false から始まる）
    const connectorsOff = readProjectConfig(`${project}/project.json`).threadConnectors === false;
    // キーの並びは移す前の bash の jq -nc と同じ（run.sh のテストが --settings の文字列を比べる）。
    // 入力を受けた時点で前の報告は済んだことになるので、報告の印を消す（bin/prompt-submitted。バックグラウンドの作業の終わりの
    // 知らせでは消さない）。done の後の入力に thread が報告せずに返事だけで答えたら、ターンの終わりに done の印を置き直す（Stop の
    // hook の bin/turn-stopped）。
    // auto-memory は切る。thread は auto-memory に書かず（学びは project memory に書く）、索引は要る場面でだけ読めばよいのに、
    // 切らないと索引（zumen-engine で約 10k トークン）が毎回の入力に載る。読む場面は prompt に書く（render-prompt.ts の {auto_memory}）。
    // 次の入力の候補（prompt suggestion）は切る。thread の入力は coordinator が送るので候補は使われないのに、ターンごとに候補を作る
    // 呼び出しが走る（2026-11-30〜12-06 のテレメトリで thread 分が $45.92/7 日）。coordinator は user が打つので残す
    settings = {
      permissions: { allow: [`Bash(${o.bin}/report *)`] },
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: "command", command: shellWord(`${o.bin}/prompt-submitted`) }] }],
        Stop: [{ hooks: [{ type: "command", command: shellWord(`${o.bin}/turn-stopped`) }] }],
      },
      autoMemoryEnabled: false,
      promptSuggestionEnabled: false,
      env: {
        OTEL_RESOURCE_ATTRIBUTES: otelResourceAttributes(project, `local_projects.thread=${o.dir.slice(o.dir.lastIndexOf("/") + 1)}`),
        ANTHROPIC_DEFAULT_OPUS_MODEL: PINNED_OPUS_MODEL,
      },
      ...(connectorsOff ? { disableClaudeAiConnectors: true } : {}),
    };
    // --resume では記録に追記されるので、起動前の大きさより後ろだけを見る
    const transcript = transcriptOf(o.session);
    if (transcript !== null) offset = statSync(transcript).size;
  } catch (e) {
    console.error((e as Error).message);
    return null;
  }
  // 説明を残すと決めた skill のほかは、説明を一覧から外す（coordinator は open が別の一覧で外す）
  settings = withThreadSkills(settings, o.dir, `${mod}/templates`);
  if (settings === null) return null;
  // 再開では、同じ会話を 2 つの claude で動かさない。start は会話の id を新しく作るので確かめない
  if (o.extraArgs[0] === "--resume") {
    const running = terminalsOfSession(o.session);
    if (running === null) {
      console.error("同じ会話の claude が動いていないかを hc から確かめられなかったので、thread の claude を起動していません。少し待って同じコマンドを繰り返してください。");
      return null;
    }
    if (running.length > 0) {
      // 記録の terminal で動いているのに再開に来たのは、is_claude_with が起動引数の prompt のパスを実体でも一致と見なかったとき
      let recorded: string;
      try {
        recorded = jqRawOrEmpty(jqField(JSON.parse(readFileSync(`${o.dir}/thread.json`, "utf8")), "terminal"));
      } catch (e) {
        console.error((e as Error).message);
        return null;
      }
      if (running.join("\n") === recorded) {
        console.error(
          `この thread の会話（${o.session}）の claude は thread.json の terminal（${recorded}）で動いていますが、起動引数の prompt のパスがこの thread の prompt（${o.dir}/system-prompt.md）と実体で一致しないので（thread のフォルダを移したか、古い置き場の symlink を外した）、動いている thread とみなせませんでした。もう 1 本は起動していません。user に伝えて判断を仰いでください。`,
        );
      } else {
        console.error(
          `この thread の会話（${o.session}）の claude が、thread.json に記録の無い terminal（${running.join(" ")}）で動いているので、もう 1 本は起動していません。user に伝えて判断を仰いでください。`,
        );
      }
      return null;
    }
  }
  // 再開では、前の terminal で受けた入力と報告の印を持ち越さない。hook が動く前の一覧に前の報告を出さないよう、起動の前に消す
  clearCurrentReport(o.dir);
  rmSync(`${o.dir}/${INPUT_ID_FILE}`, { force: true });
  rmSync(`${o.dir}/${INPUT_SIZE_FILE}`, { force: true });
  // defer-artifact は Artifact を遅延ロードにする Claude Code の plugin。coordinator 用の command がある plugin/ は渡さない。
  // Claude in Chrome は、ブラウザを使う thread（start・message の --chrome）のほかは切る。切らないと、使わない thread でも system prompt の
  // 節・MCP の指示・遅延ツールの名前 20 件が毎回の入力に載る。user の既定（claudeInChromeDefaultEnabled）に左右されないよう、どちらの
  // 場合も明示して渡す。常駐の thread（start の --lean）は、決まった手順を定期実行で繰り返し、context が大きくなるたびに作り直すので、
  // 使わない一覧とツールを読み込まずに、起動直後の入力を小さくする
  const launched = hostLaunch(o.dir, o.session, [
    ...configEnv,
    "claude",
    "--model",
    o.model,
    "--effort",
    effort,
    o.chrome ? "--chrome" : "--no-chrome",
    "--permission-mode",
    "auto",
    "--disallowedTools",
    o.lean ? `${UNUSED_TOOLS},${LEAN_UNUSED_TOOLS}` : UNUSED_TOOLS,
    "--name",
    o.display,
    "--append-system-prompt-file",
    `${o.dir}/system-prompt.md`,
    "--settings",
    JSON.stringify(settings),
    "--plugin-dir",
    `${mod}/defer-artifact`,
    ...o.extraArgs,
    o.message,
  ]);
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
      reason = `thread の claude（terminal ${address}）の状態か会話の記録を読めなかったので終わらせました。`;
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
          reason = `thread の claude の最初のターンが、Enter で ${TURN_RESEND_MAX} 回送り直しても API に送られる前に取り消され、本文が入力欄に戻ったので終わらせました。`;
          break;
        }
        if (!hostKeys(address, "enter").ok) {
          reason = "thread の claude の最初のターンが API に送られる前に取り消され、入力欄に戻った本文を送り直せなかったので終わらせました。";
          break;
        }
        resent++;
        console.error(`thread の claude の最初のターンが API に送られる前に取り消され、本文が入力欄に戻っていたので、Enter で送り直しました（${resent} 回目）。`);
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
        "thread の claude は最初のメッセージを受け取って動いていますが、hc に状態を通知していません（この会話のあいだ通知しません）。許可の確認で止まっても hc は知らせず、sidebar の「Needs you」・macOS の通知にも出ず、一覧では最初の報告まで「未報告」と出ます。このことを user に 1 行で伝えてください（thread は動いているので、ほかの対応は要りません）。",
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
        `thread は動いていますが、会話の記録の skill の名前を ${threadSkillNamesSeenFile()} に足せませんでした（足せないままだと、Claude Code の組み込みの skill が次の thread でも説明つきで載ります）。このことを user に 1 行で伝えてください（thread への対応は要りません）。`,
      );
    }
    return address;
  }
  if (reason === "" && progress === "received") {
    reason = "thread の claude は最初のメッセージを受け取りましたが、起動後 60 秒たってもターンが始まらない（API への送信が会話の記録に入らない）ので終わらせました。";
  } else if (reason === "") {
    reason = "thread の claude が起動後 60 秒たっても、最初のメッセージが会話の記録に入っていないので終わらせました（信頼確認などのダイアログで止まっていた可能性があります）。";
  }
  const screen = screenOf(address) ?? "";
  hostKill(address, "ignore");
  console.error(`${reason} 最後の画面:`);
  console.error(screen);
  console.error("thread の claude を起動できていません。上の理由と画面を user に見せて判断を仰いでください。同じコマンドを繰り返さないでください。");
  return null;
}
