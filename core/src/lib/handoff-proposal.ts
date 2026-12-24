// coordinator に引き継ぎを提案させる知らせ（bin/watch）と報告への添え書き（bin/report）が共有する決まり。_lib.sh の
// HANDOFF_PROPOSE_STEP_TOKENS・HANDOFF_FRESH_TOKENS・handoff_proposal_due・mark_handoff_proposed・handoff_proposal_line・format_tokens・
// coordinator_session_of の写しで、bin/watch（bash）が使うので bash の側も残る。変えるときは両方を直す
import { writeFileSync } from "node:fs";
import { firstLineOf } from "./report-mark.ts";

// 同じ会話では、前の提案から context がこれだけ増えるまで次の提案を出さない。断られた提案を、作業が進むまで繰り返さないため
export const HANDOFF_PROPOSE_STEP_TOKENS = 50000;
// 引き継いだ直後の coordinator の context。再開のターン（progress と status.json を読む）の後の実測の中央値は 108k（t053）
export const HANDOFF_FRESH_TOKENS = 110000;

// coordinator の context が <閾値> 以上で、同じ会話でまだ提案していないか、前の提案から HANDOFF_PROPOSE_STEP_TOKENS 以上
// 増えたか。印（project の handoff-proposed。「会話の id context」の 1 行）は bin/watch と bin/report で共有する
export function handoffProposalDue(projectDir: string, session: string, tokens: number, threshold: number): boolean {
  if (tokens < threshold) return false;
  const [proposedSession = "", proposedTokens = ""] = firstLineOf(`${projectDir}/handoff-proposed`).split(/[ \t]+/);
  if (proposedSession !== session) return true;
  // bash の算術と同じく、数でない・無い context は 0 とみなす
  const previous = /^[0-9]+$/.test(proposedTokens) ? Number(proposedTokens) : 0;
  return tokens >= previous + HANDOFF_PROPOSE_STEP_TOKENS;
}

export function markHandoffProposed(projectDir: string, session: string, tokens: number): void {
  writeFileSync(`${projectDir}/handoff-proposed`, `${session} ${tokens}\n`);
}

// coordinator が user に返す、引き継ぎの提案の 1 行
export function handoffProposalLine(tokens: number): string {
  return `「context が ${formatTokens(tokens)} です。席を外すなら先に引き継ぐと、prompt cache が切れた後に書き直す会話が約 ${formatTokens(HANDOFF_FRESH_TOKENS)} に減ります（引き継ぐなら「引き継いで」）」`;
}

// jq の round と同じく、0.5 は 0 から遠い側に丸める
function round(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n));
}

// トークン数を claude の statusline と同じ丸めで書く（150k、94.4k、901。1000 は 1k）。state.js の contextLabel と揃える
export function formatTokens(tokens: number): string {
  if (tokens >= 100000) return `${round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${round(tokens / 100) / 10}k`;
  return `${tokens}`;
}

// coordinator の会話の id。/clear で会話の id が変わるので、open が coordinator に渡す SessionStart hook が起動・再開・/clear の
// たびに project の coordinator-session に書く。無ければ null
export function coordinatorSessionOf(projectDir: string): string | null {
  const session = firstLineOf(`${projectDir}/coordinator-session`);
  return session === "" ? null : session;
}
