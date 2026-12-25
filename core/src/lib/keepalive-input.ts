// 見張りが prompt cache を延ばすために送る入力の先頭（local projects が送る目印）。agent の層の人の入力の見分け
// （agent/claude-code/transcript.ts の fromHuman）が読む。keepalive.ts に置くと、keepalive.ts → agent/agent.ts →
// agent/claude-code/transcript.ts → keepalive.ts の循環になるので分ける
export const KEEPALIVE_INPUT_HEAD = "[local-projects keepalive]";
