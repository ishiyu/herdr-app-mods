// coordinator に、送り手の印（<hc from>）で包まない 1 回の入力を送る。見張りの知らせ（bin/pr-watch）と監視の部品（monitor/src/<名前>/）が
// 同じ確かめ方で送るよう、ここだけで決める。相手が coordinator の agent であることを確かめてから、user の書きかけと混ぜない
// sendKeepingDraft で送る。coordinator が動いていない・別の agent に替わった・許可待ちなどで送れなければ false
import { isAgentWith, sendKeepingDraft } from "./agent/agent.ts";
import { jqField, jqRawOrEmpty } from "./jq.ts";
import { readProjectConfig } from "./project-config.ts";

export function sendToCoordinator(projectDir: string, text: string): boolean {
  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  return (
    coordinator !== "" &&
    isAgentWith(coordinator, `${projectDir}/coordinator-prompt.md`) === "running" &&
    sendKeepingDraft(coordinator, text)
  );
}
