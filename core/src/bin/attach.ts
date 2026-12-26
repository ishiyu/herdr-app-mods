// pj attach の本体。thread の terminal が動いていれば、その画面を user に見せる（lib/host.ts の hostAttach）。
// 引数の検査（project.json がある・id が t<数字>）は pj が済ませて渡す。
// host は project.json の host で選ぶ（thread の terminal の番号はその host のもので、一覧のプラグインのように host の terminal の
// 外から呼ばれても取り違えないように）。
//
// usage: bun attach.ts <project のフォルダの絶対パス> <thread の id>
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { reject } from "../lib/cli.ts";
import { hostAttach, hostGet, useHostOf } from "../lib/host.ts";
import { jqField, jqRaw } from "../lib/jq.ts";
import { threadTerminalOrReject } from "./thread-terminal.ts";

// bun は symlink を解いたパスにするので、pj を symlink から呼んだときの pj の置き場とは違うことがある
const BIN = dirname(fileURLToPath(import.meta.url));

const [project, id] = process.argv.slice(2);
const terminal = threadTerminalOrReject(project, id);
useHostOf(project);
const got = hostGet(terminal);
let state: string;
if (got.ok) state = jqRaw(jqField(JSON.parse(got.json), "state"));
else if (got.code === 3) state = "gone";
else reject(`thread ${id} の terminal（${terminal}）の様子を host から読めませんでした`);
if (state !== "live") reject(`thread ${id} の terminal（${terminal}）は動いていません（止まった thread は ${BIN}/message で再開できます）`);
const attached = hostAttach(terminal);
process.exit(attached.ok ? 0 : attached.code);
