// host の実装（host/src/<名前>/）が実行時に使ってよい中核の部品。実装は中核のファイルをここからだけ実行時に import し、
// ほかの中核のファイルからは型だけを読む（core/tests/run.sh の test_host_imports_core_only_through_host_api）。中核の部品のファイルを
// 動かしたり名前を変えたりしたときに、直す所がこのファイルだけになり、host の実装が黙って壊れないようにするため。
// lib/host.ts はここを import も re-export もせず、ここも lib/host.ts を re-export しない。host.ts が実装を読み込む途中で、
// 実装がここを読むので循環する
export { CHILD_MAX_BUFFER, spawnFailure } from "./child-process.ts";
export { jqRawOrEmpty } from "./jq.ts";
