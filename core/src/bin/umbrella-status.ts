// project の umbrella（project の作業をまとめる親 issue）の配下を GitHub から取り、<project>/umbrella/status.json に書く。
// GitHub は読むだけ。取り直しの処理は lib/umbrella-fetch.ts（bin/overview も同じ処理を呼ぶ）。
// 入口は拡張子の無い umbrella-status で、import されたら動く。
//
// usage: umbrella-status <project のフォルダ>
import { resolve } from "node:path";
import { reject, usage } from "../lib/cli.ts";
import { isFileOrThrow } from "../lib/project-config.ts";
import { refetchUmbrellaStatus } from "../lib/umbrella-fetch.ts";

const args = process.argv.slice(2);
try {
  if (args.length !== 1 || !isFileOrThrow(`${args[0]}/project.json`)) usage(["<project のフォルダ>"]);
} catch (e) {
  reject(`umbrella-status: ${(e as Error).message}`);
}
try {
  await refetchUmbrellaStatus(resolve(args[0]));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
