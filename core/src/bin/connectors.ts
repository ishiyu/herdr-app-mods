// project の thread で claude.ai の connector（Datadog・Slack・Claude Docs など）を読み込むかを決める・いまの値を見る。
// coordinator が user に頼まれて呼ぶ。project.json の threadConnectors に書き、thread の起動（lib/launch-thread.ts の launchThread。
// start・message の再開・引き継ぎ）が読んで、agent/src/claude/launch.ts の threadLaunchSettings が --settings に組み立てる。
// off で false を、on で true を書く。bin/open が新しく作る project は false から始まり、欄の無い project（欄ができる前に作ったもの）は
// 読み込む。on で欄を消さないのは、user が戻した project と、欄ができる前の project を見分けるため。coordinator は project によらず常に切る（bin/open）。
// 入口は拡張子の無い connectors（open が書く許可の規則 Bash(<bin>/connectors *) がパスを名前で指すため）で、import されたら動く。
//
// usage: connectors <project のフォルダ> [on | off]
import { resolve } from "node:path";
import { agentTerms } from "../lib/agent/agent.ts";
import { reject, usage } from "../lib/cli.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";

// 動いている thread の claude は起動時の設定のままなので、効くのは次の起動から
const WHEN = "次に起動・再開する thread から効きます（動いている thread はそのまま）";

function main(args: string[]): void {
  if ((args.length !== 1 && args.length !== 2) || !isFileOrThrow(`${args[0]}/project.json`)) {
    usage(["<project のフォルダ> [on | off]"]);
  }
  const [dir, value = ""] = args;
  const path = resolve(dir, "project.json");

  switch (value) {
    case "": {
      // launchThread は false のときだけ切る。ほかの値（true・欄なし）は読み込む
      const current = readProjectConfig(path).threadConnectors;
      if (current === false) {
        console.log(`thread の ${agentTerms.connectors}: 切る（off）`);
      } else if (current === undefined || current === null) {
        console.log(
          `thread の ${agentTerms.connectors}: 読み込む（on。設定が無い。この設定ができる前に作った project で、新しく作る project は off から始まる）`,
        );
      } else {
        console.log(`thread の ${agentTerms.connectors}: 読み込む（on）`);
      }
      return;
    }
    case "off": {
      const config = readProjectConfig(path);
      config.threadConnectors = false;
      writeJsonFile(path, config);
      // 再開した会話では connector のツールは消えるが、会話の冒頭に入った名前の一覧は履歴に残り、入力は減らない
      console.log(`thread の ${agentTerms.connectors} を切るようにしました。${WHEN}。入力が減るのは新しく起動した thread からです`);
      return;
    }
    case "on": {
      const config = readProjectConfig(path);
      config.threadConnectors = true;
      writeJsonFile(path, config);
      console.log(`thread の ${agentTerms.connectors} を読み込むようにしました。${WHEN}`);
      return;
    }
    default:
      reject(`値は on か off で渡してください（受け取った値: ${value}）。省くといまの値を出します`);
  }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`connectors: ${(e as Error).message}`);
  process.exit(1);
}
