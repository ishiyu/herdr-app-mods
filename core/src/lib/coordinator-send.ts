// coordinator が知らせを受けられるかの確かめ（readyCoordinator）と、送り手の印（<hc from>）で包まない 1 回の入力（sendToCoordinator）。
// 見張りの知らせ（bin/watch・bin/pr-watch）と監視の部品（monitor/src/<名前>/）が同じ確かめ方で送るよう、ここだけで決める。
// 相手が coordinator の agent であることを確かめてから、user の書きかけと混ぜない sendKeepingDraft で送る。sendToCoordinator は
// coordinator が動いていない・別の agent に替わった・許可待ちなどで送れなければ false
import { isAgentWith, sendKeepingDraft } from "./agent/agent.ts";
import { jqField, jqRawOrEmpty } from "./jq.ts";
import { readProjectConfig } from "./project-config.ts";

// 知らせを送る coordinator の terminal。coordinator の agent が動いていなければ null。何件も送る呼び出し側は、1 回確かめてから
// sendKeepingDraft で送る（件ごとに確かめ直さない）
export function readyCoordinator(projectDir: string): string | null {
  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  return coordinator !== "" && isAgentWith(coordinator, `${projectDir}/coordinator-prompt.md`) === "running" ? coordinator : null;
}

export function sendToCoordinator(projectDir: string, text: string): boolean {
  const coordinator = readyCoordinator(projectDir);
  return coordinator !== null && sendKeepingDraft(coordinator, text);
}
