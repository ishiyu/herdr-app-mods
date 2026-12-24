// project を開く本体: 無ければ repo の置き場（dataDirOf）の <name>/ を作り、coordinator の claude の起動に要るものをそろえて、
// 起動の記録を入口に返す。hc の terminal の中で実行する。Herdr アプリの terminal の中なら、右に thread の一覧の pane も開く
// （<repo>/herdr-mod/src/bin/open-list）。
// 入口 open（bash）が子として起動し、記録を読んで claude を exec する。Node・Bun にはプロセスを置き換える exec が無く、open の
// プロセスがそのまま coordinator の claude になる関係（見張りに渡す PID が claude の PID になる、pj open の exec の連鎖で terminal の
// 前面のプロセスが claude になる）を入口の bash で保つため。
//
// usage: bun open.ts <MOD_DIR> <入口の PID> <起動の記録のファイル> <name> [--new] [--config-dir <絶対パス> | --config-dir default]
//   MOD_DIR       入口が呼ばれたパスから決めた論理のパス（古いパス <repo>/project-threads/bin/open から呼べば <repo>/project-threads）
//   入口の PID    exec の後に coordinator の claude の PID になる。見張りと常駐に渡す
//   起動の記録    NUL で区切って順に、coordinator の CLAUDE_CONFIG_DIR（空なら外す）・作業フォルダ・claude の引数を書く
//   --new         前回の coordinator の会話を引き継がず、新しい会話で開く
//   --config-dir  この project の coordinator・thread を動かす Claude の設定フォルダ（アカウント）を project.json の
//                 claudeConfigDir に書いてから開く。default で欄を消し、既定のアカウント（~/.claude）に戻す。
//                 省くと project.json の値のまま開く
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { spawnFailure } from "../lib/child-process.ts";
import { claudeConfigDirOf } from "../lib/claude-config.ts";
import { isClaudeWith } from "../lib/claude-terminal.ts";
import { usage, reject } from "../lib/cli.ts";
import { cloudHubConfigFile, cloudHubUrl, cloudWatchSource } from "../lib/cloud-watch-config.ts";
import { isDirectory } from "../lib/find-projects.ts";
import { hostRunChild, hostSelf } from "../lib/host.ts";
import { jqField, jqRawOrEmpty } from "../lib/jq.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { PINNED_OPUS_MODEL, UNUSED_TOOLS } from "../lib/launch-thread.ts";
import { otelResourceAttributes } from "../lib/otel.ts";
import { isFileOrThrow, readProjectConfig, type ProjectConfig } from "../lib/project-config.ts";
import { reopenCommand } from "../lib/reopen-command.ts";
import { rulesDir } from "../lib/rules-dir.ts";
import { withKeptSkills } from "../lib/skill-overrides.ts";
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

// repo の project と repo 固有の決まりを置くフォルダ（置き場）。新しい名前（.local/local-projects）があればそれ、無くて古い名前
// （.local/hc-projects）があればそれ、どちらも無ければ新しい名前（作るのは呼び出し側）。置き場を移す前の repo で新しい名前の側に
// project や決まりの雛形を作ると、state.js の policyPathsOf が新しい側を先に読み、user が古い側に書いた repo 固有の決まりが
// 空の雛形に隠れる。project のフォルダと決まりの雛形の両方をここで決める
function dataDirOf(repo: string): string {
  if (!isDirectory(`${repo}/.local/local-projects`) && isDirectory(`${repo}/.local/hc-projects`)) return `${repo}/.local/hc-projects`;
  return `${repo}/.local/local-projects`;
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

  // thread の報告は host がこの terminal に届ける。host の外では届け先が無い
  const ownTerminal = hostSelf();
  if (ownTerminal === null) process.exit(1);
  const dataDir = dataDirOf(repoRootOf());
  const projectDir = `${dataDir}/${a.name}`;
  const configFile = `${projectDir}/project.json`;

  // 同じ project の coordinator が別の terminal で動いていれば、何も書く前に断る。開くと coordinator.terminal と見張りを
  // この terminal に付け替えるので、報告・マージ・クラウドのセッションの知らせは新しい方にしか届かず、前の方は知らせを
  // 受けないまま動き続ける（2026-12-24 の external-api）。--continue なら同じ会話をもう 1 つのプロセスで開く。--new でも断る
  // （新しい会話で開くのであって、2 つ目を開くのではない）。見るのは記録された terminal だけ。ここで断るので、2 つ目は起動せず、
  // 記録された terminal が動いている coordinator のすべてになる。記録された terminal そのもので打ったなら、その前面は
  // この open なので確かめない。hc から読めないときも断る（動いていないとみなすと 2 つ目を起こしうる）
  if (isFileOrThrow(configFile)) {
    const recorded = jqRawOrEmpty(jqField(readProjectConfig(configFile).coordinator, "terminal"));
    if (recorded !== "" && recorded !== ownTerminal) {
      const running = isClaudeWith(recorded, `${projectDir}/coordinator-prompt.md`);
      if (running === "running") {
        reject(
          `project ${a.name} の coordinator が terminal ${recorded} で動いているので、開いていません（2 つ目を開くと、報告や知らせが新しい方にしか届かなくなります）。続けるなら terminal ${recorded} に移ってください。この terminal で開くなら、terminal ${recorded} の coordinator を /pj:exit で終えてから、open をもう一度実行してください`,
        );
      }
      if (running === "unreadable") {
        reject(
          `hc から project ${a.name} の coordinator の terminal ${recorded} の状態を読めなかったので、開いていません（動いていれば 2 つ目を開くことになります）。少し待って、open をもう一度実行してください`,
        );
      }
    }
  }

  // coordinator を動かす Claude の設定フォルダ（アカウント）を、project の値（--config-dir で渡せば、その値）にそろえる。
  // coordinator は open を打った terminal の環境を受け継ぐので、terminal の CLAUDE_CONFIG_DIR に任せると、別のアカウントで
  // 開いたり、--continue で別のアカウントの会話を拾ったりする。値の無い project では外す（既定のアカウント）。~/.claude を
  // 明示して付けると、Claude Code が Keychain の認証の項目の名前を変え、ログインが見えなくなる（claude-config.ts）。
  // skill の一覧（withKeptSkills）と prompt の auto-memory の索引も、このフォルダから引くので、先にそろえる。
  // 後で起こす子（open-list・hc run）も、この環境を受け継ぐ
  let claudeDir: string;
  if (a.configDir !== null) {
    const home = `${process.env.HOME}/.claude`;
    if (a.configDir === "default") {
      claudeDir = "";
    } else if (!a.configDir.startsWith("/") || !isDirectory(a.configDir)) {
      reject(
        `--config-dir には、ある Claude の設定フォルダを絶対パスで渡してください: ${a.configDir}（まだ無ければ CLAUDE_CONFIG_DIR=<パス> claude auth login でログインすると作られます）`,
      );
    } else if (isDirectory(home) && realpathSync(a.configDir) === realpathSync(home)) {
      reject(
        `--config-dir に既定の設定フォルダ（${home}）は渡せません。既定のアカウントに戻すときは --config-dir default を使ってください（明示して渡すと、Claude Code が Keychain の認証の項目の名前を変え、ログインが見えなくなります）`,
      );
    } else {
      // 値はそのまま書く。Claude Code は Keychain の項目の名前を渡されたパスの文字列から作るので、symlink を解いて書くと
      // ログインしたときの名前と変わる
      claudeDir = a.configDir;
    }
  } else if (isFileOrThrow(configFile)) {
    claudeDir = claudeConfigDirOf(projectDir);
  } else {
    claudeDir = "";
  }
  if (claudeDir !== "") process.env.CLAUDE_CONFIG_DIR = claudeDir;
  else delete process.env.CLAUDE_CONFIG_DIR;

  // coordinator の skill の一覧で説明を残す skill を 1 行に 1 つ書いたファイル（user が手で書く）。載せていない skill は名前だけに
  // する。coordinator は調べる作業を thread に任せ、説明を見て skill を選ぶことがほぼ無いのに、一覧の説明が毎回の入力に載る。
  // user が打つ /<名前> と、名前を指定した Skill ツールの呼び出し（hook が起動させる session-goal など）は名前だけでも動く。
  // thread 用の一覧（skill-overrides.ts の threadSkillsFile）とは分ける。thread 用は repo の skill の説明を残すので、共有すると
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

  // 一覧の pane を開く処理は Herdr の画面の側（<repo>/herdr-mod/src/bin/）に置く。開いた pane は listPane に記録し、次に開くときに閉じさせる
  // （残っていると 2 枚になる）。開けなくても project は開く（一覧が出ないだけ。理由は open-list が出す）。
  // 一覧を開かなかったとき（Herdr アプリの外・開けなかった）は listPane の記録を消す。古い番号を残すと、Herdr アプリの再起動などで
  // その番号が別の pane に使われた後に、次に開くときに関係の無い pane を閉じうる（前回の一覧の pane が残って 2 枚になることはある）
  // repo は物理のパスで決める。MOD_DIR は論理のパスなので、古いパス（repo の symlink project-threads → core/src）から
  // 呼ぶと <repo>/project-threads になり、MOD_DIR からの .. の数では repo に届かない。realpathSync(`${modDir}/../..`) は .. を
  // symlink を解く前に字面で詰めるので、MOD_DIR の実体から 2 つ上をたどる
  const repoDir = dirname(dirname(realpathSync(modDir)));
  let listPane: string | null = null;
  if ((process.env.HERDR_SESSION ?? "") !== "") {
    const previous = jqRawOrEmpty(readProjectConfig(configFile).listPane);
    const opened = spawnSync(`${repoDir}/herdr-mod/src/bin/open-list`, [projectDir, ownTerminal, previous], {
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
    });
    if (opened.error !== undefined) console.error(`thread の一覧の pane を開く open-list を起動できません: ${spawnFailure(opened)}`);
    else if (opened.status === 0) listPane = opened.stdout.replace(/\n+$/, "");
  } else {
    console.error("Herdr アプリの terminal の外なので、thread の一覧は開きません");
  }

  // coordinator.bin は、この coordinator が使う bin/ のフォルダ。一覧（mod の写しで動く）は回答欄の答えをここの answer で送る。
  // coordinator の prompt と同じ bin/ を使わせ、bin/ の直しを main に入れた時点で効かせる（写しの bin/ は置き直すまで古い）
  // claudeConfigDir は --config-dir を渡したときだけ書き換える。thread の起動（core/src/lib/launch-thread.ts の launchThread）と、
  // hc run で起動される見張りなどが読む。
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
  if (a.configDir !== null) {
    if (claudeDir === "") delete config.claudeConfigDir;
    else config.claudeConfigDir = claudeDir;
  }
  writeJsonFile(configFile, config);

  // SessionStart hook は coordinator の会話の id を project の coordinator-session に書く。見張りと report が coordinator の会話の
  // 記録から context と最後の応答の時刻を取り、引き継ぎを提案させるのに使う。/clear で会話の id が変わるので、起動・再開・/clear の
  // たびに動く SessionStart で書く。hook の stdout は会話に入るので出さない。パスは単一引用符で囲む（worktree のパスなどに = が入る）
  // disableClaudeAiConnectors: coordinator は claude.ai の connector（Slack・Datadog・Claude Docs など）を使わない（thread に
  // 任せる）のに、MCP の指示とツールの名前が毎回の入力に載る。thread は使う project があるので、thread の起動では
  // project の設定（threadConnectors。上で新しく作る project は false）で切ったときだけ切る
  const sessionFile = `'${projectDir.replaceAll("'", "'\\''")}/coordinator-session'`;
  const settings = {
    permissions: { allow: ALLOWED_COMMANDS.map((name) => `Bash(${bin}/${name} *)`) },
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: `jq -r .session_id > ${sessionFile}.tmp && mv ${sessionFile}.tmp ${sessionFile}` }] }] },
    disableClaudeAiConnectors: true,
    env: { OTEL_RESOURCE_ATTRIBUTES: otelResourceAttributes(projectDir, "local_projects.role=coordinator"), ANTHROPIC_DEFAULT_OPUS_MODEL: PINNED_OPUS_MODEL },
    ...skillSettings,
  };
  // model と effort は --continue で開き直すときも渡す。claude は --continue で model は引き継ぐが effort は引き継がない
  // （渡さないと既定に戻る）。渡せば前の会話の値より優先される
  const claudeArgs = [
    "--permission-mode",
    "auto",
    "--model",
    "opus",
    "--effort",
    "high",
    // Agent: coordinator は subagent を起動しない（調べる作業は thread に任せる）のに、ツールの定義と agent の一覧が毎回の
    // 入力に載る。thread は使うので、UNUSED_TOOLS には入れない
    "--disallowedTools",
    `${UNUSED_TOOLS},Agent`,
    // coordinator はブラウザを操作しない（thread に任せる）のに、Claude in Chrome の指示とツールの名前が毎回の入力に載る
    "--no-chrome",
    // coordinator は MCP のツールを使わない（調べる作業は thread に任せる）のに、MCP の指示と遅延ツールの名前が毎回の入力に載る。
    // 作業フォルダ（repo の .local/local-projects/<name>）から上へたどって repo の .mcp.json が読まれる（zumen-engine の Datadog・
    // Terraform）。--strict-mcp-config は --mcp-config で渡したもののほかの MCP を読まない（user・project・plugin の MCP とも）。
    // thread の起動は coordinator の引数を受け継がないので、thread はこれまでどおり読む
    "--strict-mcp-config",
    "--name",
    `project:${a.name}`,
    "--append-system-prompt-file",
    `${projectDir}/coordinator-prompt.md`,
    "--settings",
    JSON.stringify(settings),
    // /pj:clear・/pj:exit・/pj:umbrella・/pj:overview・/pj:relay・/pj:merged・/pj:dashboard-thread-count・/pj:status の
    // command だけの plugin（上で展開した）。
    // 言葉で頼まれたときと回送が届いたときは、coordinator が Skill ツールで同じ本文を読み込む
    "--plugin-dir",
    pluginDir,
    // Artifact を遅延ロードにする Claude Code の plugin（thread と共有する）
    "--plugin-dir",
    `${modDir}/defer-artifact`,
  ];
  // project のフォルダを作業フォルダにするのは coordinator だけなので、--continue が拾うのは前回の coordinator の会話。
  // /clear の後に開き直しても、/clear より後の会話を拾う
  if (!created && !a.fresh) claudeArgs.push("--continue");

  // 報告の遅れの見張りを、この terminal の子として起動し、入口の PID を渡す。入口は claude を exec するので、
  // この PID が coordinator の claude になり、見張りはそれが終わったら終わる。hc の子が親と一緒に終わるのは、この terminal の
  // program（open を打ったシェル）が終わったときなので、hc には任せられない（claude が終わってもシェルが残る）。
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
  // 入口が bash の read -d '' で 1 つずつ読むので、どの値も NUL で終える
  writeFileSync(record, [claudeDir, projectDir, ...claudeArgs].map((value) => `${value}\0`).join(""));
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
