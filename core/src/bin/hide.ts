// pj hide の本体。thread の画面を user の前から下げ、プログラムは動かしたままにする（lib/host.ts の hostHide）。
// 引数の検査（project.json がある・id が t<数字>）は pj が済ませて渡す。host は attach と同じく project.json の host で選ぶ。
// 動いているかは確かめない（止まった terminal は host が「無い」と断る）。
//
// usage: bun hide.ts <project のフォルダの絶対パス> <thread の id>
import { hostHide, useHostOf } from "../lib/host.ts";
import { threadTerminalOrReject } from "./thread-terminal.ts";

const [project, id] = process.argv.slice(2);
const terminal = threadTerminalOrReject(project, id);
useHostOf(project);
const hidden = hostHide(terminal);
process.exit(hidden.ok ? 0 : hidden.code);
