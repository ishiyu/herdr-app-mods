// 監視の部品（monitor/src/<名前>/）が実行時に使ってよい中核の部品。部品は中核のファイルをここからだけ実行時に import し、
// ほかの中核のファイルからは型だけを読む（core/tests/run.sh の test_core_has_no_cloud_monitor）。中核の部品のファイルを
// 動かしたり名前を変えたりしたときに、直す所がこのファイルだけになり、監視の部品が黙って壊れないようにするため。
// lib/monitor.ts はここを import も re-export もしない。monitor.ts が部品を読み込む途中で、部品がここを読むので循環する
export { readyCoordinator, sendToCoordinator } from "./coordinator-send.ts";
export { lastLineEpoch, sendKeepingDraft, transcriptOf } from "./agent/agent.ts";
export { hostGet, hostNotifiesParent, hostTerminals, useHostOf } from "./host.ts";
export { appendNotices } from "./notices.ts";
export { firstLineOf, writeLine } from "./report-mark.ts";
export { isFileOrThrow, readProjectConfig } from "./project-config.ts";
export { dueEpochOf, threadFilesNamed } from "./thread-dir-files.ts";
export { stoppingTerminalOf } from "./thread-stop-mark.ts";
export { jqRaw, jqRawOrEmpty } from "./jq.ts";
export { localHourMinute, parseUtcStamp } from "./clock.ts";
export { usage } from "./cli.ts";
export { CHILD_MAX_BUFFER, spawnFailure } from "./child-process.ts";
export { trimEndSpaces, trimStartSpaces } from "./text.ts";
