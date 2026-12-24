// project の umbrella（project の作業をまとめる親 issue）を登録する・外す。coordinator が user に頼まれて呼ぶ。
// project.json の umbrella（owner/repo#番号）と umbrellaTitle（登録した時点の題名）に書き、一覧のヘッダと
// bin/next-actions が読む。
// 入口は拡張子の無い umbrella（open が書く許可の規則 Bash(<bin>/umbrella *) がパスを名前で指すため）で、import されたら動く。
//
// usage: umbrella <project のフォルダ> <owner/repo#番号 | issue の URL>
//        umbrella <project のフォルダ> --clear
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { spawnFailure } from "../lib/child-process.ts";
import { reject, usage } from "../lib/cli.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";

// どちらも 1 つ目が owner/repo、2 つ目が issue の番号
const UMBRELLA_FORMS = [
  /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([0-9]+)$/,
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/([0-9]+)\/?$/,
];

const USAGE = ["<project のフォルダ> <owner/repo#番号 | issue の URL>", "<project のフォルダ> --clear"];

// gh の stderr はそのまま流し、答えは末尾の改行だけを落とす。失敗したら、呼び出し元が文に添える理由（終了コードなど）を返す
function gh(args: string[], cwd?: string): { ok: true; stdout: string } | { ok: false; reason: string } {
  const result = spawnSync("gh", args, { cwd, stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
  const reason = spawnFailure(result);
  if (reason !== null) return { ok: false, reason };
  return { ok: true, stdout: result.stdout.replace(/\n+$/, "") };
}

function main(args: string[]): void {
  if (args.length !== 2 || !isFileOrThrow(`${args[0]}/project.json`) || args[1] === "") usage(USAGE);
  const [dir, given] = args;
  const path = resolve(dir, "project.json");
  const nextActions = resolve(dir, "next-actions.md");
  // project は open が <repo>/.local/<置き場>/<name> に作る（置き場は _lib.sh の data_dir_of）。symlink を
  // たどらずに字の上で上がる（.local が元の checkout への symlink の worktree でも、worktree の repo を指す）
  const repoRoot = resolve(dir, "../../..");
  const config = readProjectConfig(path);
  const previous = config.umbrella;

  if (given === "--clear") {
    delete config.umbrella;
    delete config.umbrellaTitle;
    writeJsonFile(path, config);
    // 外した umbrella の結果を、いまの次の一手として読ませない
    rmSync(nextActions, { force: true });
    console.log("umbrella を外しました");
    return;
  }

  const match = UMBRELLA_FORMS.map((form) => form.exec(given)).find((m) => m !== null);
  if (!match) {
    reject(`umbrella は owner/repo#123 か issue の URL で渡してください（受け取った値: ${given}）。外すときは --clear を渡します`);
  }
  const [, issueRepo, number] = match;
  const umbrella = `${issueRepo}#${number}`;

  // /next-actions の走査（devflow の scan.sh）は作業フォルダの repo を gh repo view で決める。next-actions は project を
  // 置いた checkout で回すので、umbrella の repo が違うと別の repo の同じ番号を見に行く。登録のときに断る
  const repoView = gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], repoRoot);
  if (!repoView.ok) reject(`project を置いた repo（${repoRoot}）を gh repo view で読めません: ${repoView.reason}`);
  const projectRepo = repoView.stdout;
  if (issueRepo.toLowerCase() !== projectRepo.toLowerCase()) {
    reject(
      `umbrella の repo（${issueRepo}）が、project を置いた repo（${projectRepo}）と違います。/next-actions は project を置いた checkout の repo を走査するので、${projectRepo} の issue を指定してください`,
    );
  }

  const issueView = gh(["issue", "view", number, "-R", issueRepo, "--json", "title", "-q", ".title"]);
  if (!issueView.ok) reject(`${umbrella} の issue を読めません（gh issue view が失敗）: ${issueView.reason}`);
  const title = issueView.stdout;

  config.umbrella = umbrella;
  config.umbrellaTitle = title;
  writeJsonFile(path, config);
  // 別の umbrella の結果を、いまの次の一手として読ませない
  if (previous !== umbrella) rmSync(nextActions, { force: true });
  console.log(`umbrella を ${umbrella}「${title}」にしました`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`umbrella: ${(e as Error).message}`);
  process.exit(1);
}
