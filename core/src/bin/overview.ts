// project の umbrella の配下の進み具合を GitHub から取り直し（lib/umbrella-fetch.ts）、host が開けるなら進み具合のタブに開く
// （host.ts の hostOpenOverview）。coordinator が /pj:overview で呼ぶ。GitHub は読むだけ。
// 入口は拡張子の無い overview（open が書く許可の規則 Bash(<bin>/overview *) がパスを名前で指すため）で、import されたら動く。
//
// usage: overview <project のフォルダ>
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { reject, usage } from "../lib/cli.ts";
import { hostOpenOverview, useHostOf } from "../lib/host.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import { refetchUmbrellaStatus } from "../lib/umbrella-fetch.ts";

const args = process.argv.slice(2);
try {
  if (args.length !== 1 || !isFileOrThrow(`${args[0]}/project.json`)) usage(["<project のフォルダ>"]);
  useHostOf(args[0]);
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

// jq -r '.name' と同じく、名前が無ければ null と渡す
const name: unknown = JSON.parse(readFileSync(join(projectDir, "project.json"), "utf8")).name ?? null;
process.exit(hostOpenOverview(projectDir, typeof name === "string" ? name : JSON.stringify(name)));
