// pj attach・pj hide が、thread.json から thread の terminal を読む。thread が無い・terminal が無いときの断り方を 2 つでそろえる
import { readFileSync } from "node:fs";
import { reject } from "../lib/cli.ts";
import { isReachableFile } from "../lib/fs-glob.ts";
import { jqField, jqRawOrEmpty } from "../lib/jq.ts";

export function threadTerminalOrReject(project: string, id: string): string {
  const threadFile = `${project}/threads/${id}/thread.json`;
  if (!isReachableFile(threadFile)) reject(`thread ${id} がありません（${threadFile} が無い）`);
  const terminal = jqRawOrEmpty(jqField(JSON.parse(readFileSync(threadFile, "utf8")), "terminal"));
  if (terminal === "") reject(`thread ${id} の thread.json に terminal がありません（起動しきれなかった thread です）`);
  return terminal;
}
