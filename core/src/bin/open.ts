// project を開く本体: 無ければ repo の置き場（<repo>/.local/local-projects）の <name>/ を作り、coordinator の起動に要るものをそろえて、
// 起動の記録を入口に返す。host の terminal の中で実行する。host が開けるなら、coordinator の隣に thread の一覧の pane も開く
// （host.ts の hostOpenList）。
// 入口 open（bash）が子として起動し、記録を読んで agent のプログラムを exec する。Node・Bun にはプロセスを置き換える exec が無く、open の
// プロセスがそのまま coordinator になる関係（見張りに渡す PID が coordinator の PID になる、pj open の exec の連鎖で terminal の
// 前面のプロセスが coordinator になる）を入口の bash で保つため。
//
// usage: bun open.ts <MOD_DIR> <入口の PID> <起動の記録のファイル> <name> [--new] [--config-dir <絶対パス> | --config-dir default]
//   MOD_DIR       入口が呼ばれたパスから決めた論理のパス（symlink を通したパスから呼べば、その symlink を含むパス）
//   入口の PID    exec の後に coordinator の PID になる。見張りと常駐に渡す
//   起動の記録    NUL で終える値を順に、作業フォルダ・付ける環境変数の数と「名前=値」・外す環境変数の数と名前・起動するプログラム・
//                 その引数を書く（writeLaunchRecord）
//   --new         前回の coordinator の会話を引き継がず、新しい会話で開く
//   --config-dir  この project の coordinator・thread を動かす Claude の設定フォルダ（アカウント）を project.json の
//                 claudeConfigDir に書いてから開く。default で欄を消し、既定のアカウント（~/.claude）に戻す。
//                 省くと project.json の値のまま開く
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  agentConfigDirOf,
  checkAgentConfigDirOption,
  coordinatorLaunchOf,
  isAgentWith,
  setAgentConfigDir,
  withKeptSkills,
  type AgentLaunch,
} from "../lib/agent/agent.ts";
import { spawnFailure } from "../lib/child-process.ts";
import { usage, reject } from "../lib/cli.ts";
import { cloudHubConfigFile, cloudHubUrl, cloudWatchSource } from "../lib/cloud-watch-config.ts";
import { isDirectory } from "../lib/fs-glob.ts";
import { detectedHostName, hostName, hostOpenList, hostRunChild, hostSelf, useHost, useHostOf } from "../lib/host.ts";
import { jqField, jqRawOrEmpty } from "../lib/jq.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { otelResourceAttributes } from "../lib/otel.ts";
import { isFileOrThrow, readProjectConfig, type ProjectConfig } from "../lib/project-config.ts";
import { reopenCommand } from "../lib/reopen-command.ts";
import { rulesDir } from "../lib/rules-dir.ts";
import { renderPrompt } from "./render-prompt.ts";

const USAGE = ["<name> [--new] [--config-dir <絶対パス> | --config-dir default]  (name は小文字英数字とハイフン)"];

// coordinator の許可の規則に入れるコマンド（Bash(<bin>/<名前> *)）。並びは --settings の permissions.allow の順。
// cleanup は auto mode の判定に「取り消せない削除」として拒否される（一覧を出すだけの呼び出しも）ので許可に入れる。
// 消す前に user の承認を取ることは prompt で決めている
const ALLOWED_COMMANDS = [
  "start",
  "message",
  "relay",
  "relay-received",
  "projects",
  "describe",
  "cleanup",
  "handoff",
  "umbrella",
  "next-actions",
  "close-question",
  "ask",
  "connectors",
  "thread-count",
  "memory",
  "overview",
  "status",
];

type Args = { name: string; fresh: boolean; configDir: string | null };

function parseArgs(args: string[]): Args {
  if (args.length < 1 || !/^[a-z0-9][a-z0-9-]*$/.test(args[0])) usage(USAGE);
  const parsed: Args = { name: args[0], fresh: false, configDir: null };
  for (let i = 1; i < args.length; i++) {
    switch (args[i]) {
      case "--new":
        parsed.fresh = true;
        break;
      case "--config-dir":
        if (i + 1 >= args.length) usage(USAGE);
        parsed.configDir = args[i + 1];
        i++;
        break;
      default:
        usage(USAGE);
    }
  }
  return parsed;
}

function repoRootOf(): string {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
  const failure = spawnFailure(result);
  if (failure !== null) throw new Error(`git rev-parse --show-toplevel が失敗しました: ${failure}`);
  return result.stdout.replace(/\n+$/, "");
}

// フォルダの中のファイルの相対パスとバイト列、フォルダの相対パス（下のフォルダもたどる）。diff -rq で比べるのと同じ結果にする
function treeOf(dir: string): Map<string, Buffer | null> {
  const tree = new Map<string, Buffer | null>();
  const walk = (rel: string) => {
    for (const entry of readdirSync(`${dir}/${rel}`, { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        tree.set(path, null);
        walk(path);
      } else {
        tree.set(path, readFileSync(`${dir}/${path}`));
      }
    }
  };
  walk("");
  return tree;
}

function sameTree(a: string, b: string): boolean {
  if (!isDirectory(b)) return false;
  const left = treeOf(a);
  const right = treeOf(b);
  if (left.size !== right.size) return false;
  for (const [path, bytes] of left) {
    if (!right.has(path)) return false;
    const other = right.get(path) ?? null;
    if (bytes === null || other === null ? bytes !== other : !bytes.equals(other)) return false;
  }
  return true;
}

function main(args: string[]): void {
  const [modDir, pid, record, ...rest] = args;
  if (record === undefined) throw new Error("入口から MOD_DIR・PID・起動の記録のファイルを受け取っていません");
  const a = parseArgs(rest);
  const bin = `${modDir}/bin`;

  // host は開いた環境から選び、project.json に記録する（後で動く thread・見張りは、この環境を受け継がない所からも動くので記録を読む）。
  // thread の報告は host がこの terminal に届ける。host の外では届け先が無い
  const detected = detectedHostName();
  useHost(detected);
  const ownTerminal = hostSelf();
  if (ownTerminal === null) process.exit(1);
  const dataDir = `${repoRootOf()}/.local/local-projects`;
  const projectDir = `${dataDir}/${a.name}`;
  const configFile = `${projectDir}/project.json`;

  // 同じ project の coordinator が別の terminal で動いていれば、何も書く前に断る。開くと coordinator.terminal と見張りを
  // この terminal に付け替えるので、報告・マージ・クラウドのセッションの知らせは新しい方にしか届かず、前の方は知らせを
  // 受けないまま動き続ける（2026-12-24 の external-api）。--continue なら同じ会話をもう 1 つのプロセスで開く。--new でも断る
  // （新しい会話で開くのであって、2 つ目を開くのではない）。見るのは記録された terminal だけ。ここで断るので、2 つ目は起動せず、
  // 記録された terminal が動いている coordinator のすべてになる。記録された terminal そのもので打ったなら、その前面は
  // この open なので確かめない。hc から読めないときも断る（動いていないとみなすと 2 つ目を起こしうる）。
  // 記録された terminal は project.json の host の番号なので、その host で読む。host が違えば、番号が同じでも別の terminal
  if (isFileOrThrow(configFile)) {
    const recorded = jqRawOrEmpty(jqField(readProjectConfig(configFile).coordinator, "terminal"));
    const recordedHost = useHostOf(projectDir);
    if (recorded !== "" && (recordedHost !== detected || recorded !== ownTerminal)) {
      // 記録された host のコマンドを起動できない（その host の外で開いた。Tern の CLI は Tern の pane の外では PATH に無いことが
      // 多い）ときも、読めないときと同じく断る。開き直す先を利用者が選べるよう、記録された host の名前と理由を出す
      let running: ReturnType<typeof isAgentWith>;
      try {
        running = isAgentWith(recorded, `${projectDir}/coordinator-prompt.md`);
      } catch (e) {
        reject(
          `project ${a.name} の coordinator の terminal ${recorded} を、project.json に記録された host（${recordedHost}）から読めなかったので、開いていません（${(e as Error).message}）。その host の terminal の中で open をもう一度実行してください`,
        );
      }
      if (running === "running") {
        reject(
          `project ${a.name} の coordinator が terminal ${recorded} で動いているので、開いていません（2 つ目を開くと、報告や知らせが新しい方にしか届かなくなります）。続けるなら terminal ${recorded} に移ってください。この terminal で開くなら、terminal ${recorded} の coordinator を /pj:exit で終えてから、open をもう一度実行してください`,
        );
      }
      if (running === "unreadable") {
        reject(
          `${hostName()} から project ${a.name} の coordinator の terminal ${recorded} の状態を読めなかったので、開いていません（動いていれば 2 つ目を開くことになります）。少し待って、open をもう一度実行してください`,
        );
      }
    }
    useHost(detected);
  }

  // coordinator を動かす Claude の設定フォルダ（アカウント）を、project の値（--config-dir で渡せば、その値）にそろえる。
  // coordinator は open を打った terminal の環境を受け継ぐので、terminal の CLAUDE_CONFIG_DIR に任せると、別のアカウントで
  // 開いたり、--continue で別のアカウントの会話を拾ったりする。値の無い project では外す（既定のアカウント）。~/.claude を
  // 明示して付けると、Claude Code が Keychain の認証の項目の名前を変え、ログインが見えなくなる（agent/src/claude/config-dir.ts）。
  // skill の一覧（withKeptSkills）と prompt の auto-memory の索引も、このフォルダから引くので、先にそろえる。
  // 後で起こす子（open-list・hc run）も、この環境を受け継ぐ
  let claudeDir: string;
  if (a.configDir !== null) {
    const checked = checkAgentConfigDirOption(a.configDir);
    if ("reason" in checked) reject(checked.reason);
    claudeDir = checked.dir;
  } else if (isFileOrThrow(configFile)) {
    claudeDir = agentConfigDirOf(projectDir);
  } else {
    claudeDir = "";
  }
  setAgentConfigDir(claudeDir);

  // coordinator の skill の一覧で説明を残す skill を 1 行に 1 つ書いたファイル（user が手で書く）。載せていない skill は名前だけに
  // する。coordinator は調べる作業を thread に任せ、説明を見て skill を選ぶことがほぼ無いのに、一覧の説明が毎回の入力に載る。
  // user が打つ /<名前> と、名前を指定した Skill ツールの呼び出し（hook が起動させる session-goal など）は名前だけでも動く。
  // thread 用の一覧（agent/src/claude/skill-overrides.ts の threadSkillsFile）とは分ける。thread 用は repo の skill の説明を残すので、共有すると
  // coordinator の一覧がほぼ減らない。project のフォルダを作る前に組み立てる（読めなければ何も作らずに止める）。まだ無いフォルダからも
  // git の最上位までたどって repo の skill を集められる。置き場は全 project 共通の決まりと同じフォルダ
  const coordinatorSkills = `${rulesDir()}/coordinator-skills.txt`;
  if (!existsSync(coordinatorSkills)) {
    try {
      mkdirSync(dirname(coordinatorSkills), { recursive: true });
      copyFileSync(`${modDir}/templates/coordinator-skills.txt`, coordinatorSkills);
    } catch (e) {
      console.error((e as Error).message);
      reject(
        `coordinator の skill の一覧で説明を残す skill のファイル（${coordinatorSkills}）を雛形から作れないので、coordinator を起動していません。作れない理由を直してから、open をもう一度実行してください。`,
      );
    }
    console.error(
      `coordinator の skill の一覧で説明を残す skill のファイルが無かったので、雛形から ${coordinatorSkills} を作りました（載せていない skill は名前だけになります。説明を残す skill を足したら、open <name> --new で開き直した会話から効きます）。`,
    );
  }
  const skillSettings = withKeptSkills(
    {},
    coordinatorSkills,
    projectDir,
    "coordinator の skill の一覧",
    "coordinator を起動していません。読めないファイルを直してから、open をもう一度実行してください。",
  );
  if (skillSettings === null) process.exit(1);

  let created = false;
  if (!isDirectory(projectDir)) {
    for (const sub of ["memory", "threads", "drafts"]) mkdirSync(`${projectDir}/${sub}`, { recursive: true });
    const template = readFileSync(`${modDir}/templates/CLAUDE.md`, "utf8").replace(/\n+$/, "");
    writeFileSync(`${projectDir}/CLAUDE.md`, `${template.split("{{name}}").join(a.name)}\n`);
    copyFileSync(`${modDir}/templates/MEMORY.md`, `${projectDir}/memory/MEMORY.md`);
    // repo 固有の決まりの雛形（coordinator 用と thread 用）。その repo のほかの project と共有するので、既にあれば触らない
    for (const rules of ["repo-coordinator-rules.md", "repo-thread-rules.md"]) {
      if (!existsSync(`${dataDir}/${rules}`)) copyFileSync(`${modDir}/templates/${rules}`, `${dataDir}/${rules}`);
    }
    // 新しい project の thread は claude.ai の connector を切って始める（使う作業が出たら bin/connectors で on にする）。
    // 使わない会話でも、遅延ツールの名前の一覧と MCP の指示が thread と subagent の毎回の入力に載る。
    // 欄の無い既存の project は読み込むまま（開き直しでもこの欄には触れない）
    writeJsonFile(configFile, { name: a.name, coordinator: {}, threadConnectors: false });
    created = true;
    console.error(`project を作成: ${projectDir}`);
  }

  // /pj:* の command（引き継ぎ・umbrella・回送の手順）は本文に {bin}・{project} の絶対パスを持つので、project ごとに展開した
  // plugin を渡す。Claude Code が command の本文で置き換えるのは ${CLAUDE_PLUGIN_ROOT} などだけで、そこから組んだパスは
  // 許可の Bash(<bin>/handoff *) に前方一致しない。雛形は prompts/commands/ に置き、開き直す前の coordinator が起動時に
  // 読み込んだ plugin/ とは分ける。中身が変わらなければ置き換えない（right-sidebar の Docs タブは .local の Markdown を
  // 更新の新しい順に並べるので、開くたびに command が上に出ないように）。雛形を消したときに古い展開が残らないよう、丸ごと作り直して比べる
  const pluginDir = `${projectDir}/coordinator-plugin`;
  const newPluginDir = mkdtempSync(`${projectDir}/.coordinator-plugin.`);
  mkdirSync(`${newPluginDir}/.claude-plugin`);
  mkdirSync(`${newPluginDir}/commands`);
  copyFileSync(`${modDir}/plugin/.claude-plugin/plugin.json`, `${newPluginDir}/.claude-plugin/plugin.json`);
  const context = { bin, project: projectDir, rulesDir: rulesDir(), repos: [] };
  writeFileSync(`${projectDir}/coordinator-prompt.md`, renderPrompt(`${modDir}/prompts/coordinator.md`, context));
  const commands = readdirSync(`${modDir}/prompts/commands`)
    .filter((name) => name.endsWith(".md") && !name.startsWith("."))
    .sort();
  for (const name of commands) {
    writeFileSync(`${newPluginDir}/commands/${name}`, renderPrompt(`${modDir}/prompts/commands/${name}`, context));
  }
  if (sameTree(newPluginDir, pluginDir)) {
    rmSync(newPluginDir, { recursive: true });
  } else {
    rmSync(pluginDir, { recursive: true, force: true });
    renameSync(newPluginDir, pluginDir);
  }

  // 一覧の pane は host が開く。開いた pane は listPane に記録し、次に開くときに閉じさせる（残っていると 2 枚になる）。
  // 開けなくても project は開く（一覧が出ないだけ。理由は host が出す）。
  // 一覧を開かなかったとき（開く先の無い terminal・開けなかった）は listPane の記録を消す。古い番号を残すと、host の再起動などで
  // その番号が別の pane に使われた後に、次に開くときに関係の無い pane を閉じうる（前回の一覧の pane が残って 2 枚になることはある）
  const listPane = hostOpenList(projectDir, ownTerminal, jqRawOrEmpty(readProjectConfig(configFile).listPane));

  // coordinator.bin は、この coordinator が使う bin/ のフォルダ。一覧（mod の写しで動く）は回答欄の答えをここの answer で送る。
  // coordinator の prompt と同じ bin/ を使わせ、bin/ の直しを main に入れた時点で効かせる（写しの bin/ は置き直すまで古い）
  // claudeConfigDir は --config-dir を渡したときだけ書き換える。thread の起動（core/src/lib/launch-thread.ts の launchThread が
  // agent/src/claude/config-dir.ts の configEnvOf で読み、起動の argv に付ける）と、hc run で起動される見張りなどが読む。
  // 既にあるキーは位置を変えず、無いキーは末尾に足す（project.json を読む人と diff に、開くたびの並べ替えを見せない）
  const config: ProjectConfig = readProjectConfig(configFile);
  if (listPane !== null) config.listPane = listPane;
  else delete config.listPane;
  const coordinator: unknown = config.coordinator ?? {};
  if (typeof coordinator !== "object" || coordinator === null || Array.isArray(coordinator)) {
    throw new Error(`${configFile} の coordinator がオブジェクトではありません`);
  }
  Object.assign(coordinator, { terminal: ownTerminal, bin });
  config.coordinator = coordinator;
  // coordinator.terminal はこの host の番号。後で起こす見張り（hostRunChild）が読むので、起こす前に書く
  config.host = detected;
  if (a.configDir !== null) {
    if (claudeDir === "") delete config.claudeConfigDir;
    else config.claudeConfigDir = claudeDir;
  }
  writeJsonFile(configFile, config);

  const launch = coordinatorLaunchOf({
    configDir: claudeDir,
    projectDir,
    bin,
    allowedCommands: ALLOWED_COMMANDS,
    sessionFile: `${projectDir}/coordinator-session`,
    otelAttributes: otelResourceAttributes(projectDir, "local_projects.role=coordinator"),
    skillSettings,
    display: `project:${a.name}`,
    promptFile: `${projectDir}/coordinator-prompt.md`,
    commandsPluginDir: pluginDir,
    mod: modDir,
    // 作った直後の project と --new では前回の会話を引き継がない
    resume: !created && !a.fresh,
  });

  // 報告の遅れの見張りを、この terminal の子として起動し、入口の PID を渡す。入口は coordinator を exec するので、
  // この PID が coordinator になり、見張りはそれが終わったら終わる。hc の子が親と一緒に終わるのは、この terminal の
  // program（open を打ったシェル）が終わったときなので、hc には任せられない（coordinator が終わってもシェルが残る）。
  // 前に開いたときの見張りが残っていれば、新しい見張りが止める。
  // 起動できなくても coordinator は開く（遅れを知らせないだけ）ので、理由を出して進む
  if (!runChild(projectDir, [`${bin}/watch`, projectDir, pid])) {
    console.error("報告の遅れの見張りを起動できないので、waiting の見込みを過ぎても coordinator に知らせません");
  }
  // クラウドのセッション（claude.ai の自動実装など）の知らせの常駐も、見張りと同じ理由でこの terminal の子として起動し、入口の
  // PID を渡す。前に開いたときの常駐が残っていれば、新しい常駐が止める。読む先は手元の設定で選ぶ（cloud-watch-config.ts の
  // cloudWatchSource。既定の github は設定が要らない）。読む先が workers で Workers の URL が無ければ起動しない。
  // 起動できなくても coordinator は開く（クラウドのセッションの着手・終わりを知らせないだけ）ので、理由を出して進む
  const source = cloudWatchSource();
  if (source === null) {
    console.error("クラウドのセッションの知らせの常駐の設定が読めないので、着手・終わりを coordinator に知らせません");
  } else if (source === "workers" && cloudHubUrl() === null) {
    console.error(
      `読む先が workers だが Workers の URL（${cloudHubConfigFile()} の URL=）が無いので、クラウドのセッションの着手・終わりを coordinator に知らせません`,
    );
  } else if (!runChild(projectDir, [`${bin}/cloud-watch.mjs`, projectDir, pid])) {
    console.error("クラウドのセッションの知らせの常駐を起動できないので、着手・終わりを coordinator に知らせません");
  }

  // claude は全画面で描くので、終わると会話の表示ごと消え、claude が出す「claude --resume <id>」だけが残る（再開すると
  // 元の prompt のまま続く）。起動の前に出した行は終わった後の画面に残るので、/pj:exit で終えた後の開き直し方をここで出す
  console.error(`coordinator を終えた後に新しい会話で開き直すときは ${reopenCommand(a.name, bin)} を打つ（--new を外すと前の会話の続き）`);
  writeLaunchRecord(record, launch);
}

// 起動の記録。順に、作業フォルダ・付ける環境変数の数 N・N 個の「名前=値」・外す環境変数の数 M・M 個の名前・起動するプログラム・
// その引数。入口が bash の read -d '' で 1 つずつ読むので、どの値も NUL で終える。数を前に置くのは、値に = や空の文字列が
// 入っても区切りを取り違えないため
function writeLaunchRecord(file: string, launch: AgentLaunch): void {
  const values = [
    launch.cwd,
    String(launch.setEnv.length),
    ...launch.setEnv.map(([name, value]) => `${name}=${value}`),
    String(launch.unsetEnv.length),
    ...launch.unsetEnv,
    launch.program,
    ...launch.args,
  ];
  writeFileSync(file, values.map((value) => `${value}\0`).join(""));
}

// 見張りと常駐の起動。hc を起こせなかったときも、起動できなかったのと同じく理由を出して進む
function runChild(projectDir: string, argv: string[]): boolean {
  try {
    return hostRunChild(projectDir, argv).ok;
  } catch (e) {
    console.error((e as Error).message);
    return false;
  }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`open: ${(e as Error).message}`);
  process.exit(1);
}
