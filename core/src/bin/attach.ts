// pj attach の本体。thread の terminal が動いていれば、その画面をこの terminal に出す（lib/host.ts の hostAttach）。
// 引数の検査（project.json がある・id が t<数字>）は pj が済ませて渡す。
//
// usage: bun attach.ts <project のフォルダの絶対パス> <thread の id>
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { reject } from "../lib/cli.ts";
import { isReachableFile } from "../lib/fs-glob.ts";
import { hostAttach, hostGet } from "../lib/host.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";

// bun は symlink を解いたパスにするので、pj を symlink から呼んだときの pj の置き場とは違うことがある
const BIN = dirname(fileURLToPath(import.meta.url));

const [project, id] = process.argv.slice(2);
const threadFile = `${project}/threads/${id}/thread.json`;
if (!isReachableFile(threadFile)) reject(`thread ${id} がありません（${threadFile} が無い）`);
const terminal = jqRawOrEmpty(jqField(JSON.parse(readFileSync(threadFile, "utf8")), "terminal"));
if (terminal === "") reject(`thread ${id} の thread.json に terminal がありません（起動しきれなかった thread です）`);
const got = hostGet(terminal);
let state: string;
if (got.ok) state = jqRaw(jqField(JSON.parse(got.json), "state"));
else if (got.code === 3) state = "gone";
else reject(`thread ${id} の terminal（${terminal}）の様子を host から読めませんでした`);
if (state !== "live") reject(`thread ${id} の terminal（${terminal}）は動いていません（止まった thread は ${BIN}/message で再開できます）`);
const attached = hostAttach(terminal);
process.exit(attached.ok ? 0 : attached.code);
