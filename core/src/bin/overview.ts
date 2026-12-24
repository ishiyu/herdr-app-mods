// project の umbrella の配下の進み具合を GitHub から取り直し（lib/umbrella-fetch.ts）、Herdr アプリの terminal の中なら、
// 一覧の mod を進み具合のタブに開く（<repo>/herdr-mod/src/bin/open-overview）。coordinator が /pj:overview で呼ぶ。GitHub は読むだけ。
// 入口は拡張子の無い overview（open が書く許可の規則 Bash(<bin>/overview *) がパスを名前で指すため）で、import されたら動く。
//
// usage: overview <project のフォルダ>
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { reject, usage } from "../lib/cli.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import { refetchUmbrellaStatus } from "../lib/umbrella-fetch.ts";

const args = process.argv.slice(2);
try {
  if (args.length !== 1 || !isFileOrThrow(`${args[0]}/project.json`)) usage(["<project のフォルダ>"]);
} catch (e) {
  reject(`overview: ${(e as Error).message}`);
}
const projectDir = resolve(args[0]);

try {
  await refetchUmbrellaStatus(projectDir);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}

// タブを開く処理は Herdr の画面の側（<repo>/herdr-mod/src/bin/）に置く。ほかの terminal では開く先が無い
if (!process.env.HERDR_SESSION) {
  console.error(`Herdr アプリの terminal の外なので、進み具合のタブは開きません（取り直した結果は ${projectDir}/umbrella/status.json）`);
  process.exit(0);
}
// repo は物理のパスで決める。古いパス（repo の symlink project-threads → core/src）から呼んでも、実体のパスから .. をたどる
const repoDir = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "../../..");
// jq -r '.name' と同じく、名前が無ければ null と渡す
const name: unknown = JSON.parse(readFileSync(join(projectDir, "project.json"), "utf8")).name ?? null;
// coordinator が Bash ツールから呼ぶだけで、前面のプロセスに意味は無いので、exec の代わりに子として起こす
const opened = spawnSync(join(repoDir, "herdr-mod/src/bin/open-overview"), [projectDir, typeof name === "string" ? name : JSON.stringify(name)], { stdio: "inherit" });
if (opened.error) {
  console.error(`open-overview を起動できません: ${opened.error.message}`);
  process.exit(1);
}
// シグナルで終わったら status は null
process.exit(opened.status ?? 1);
