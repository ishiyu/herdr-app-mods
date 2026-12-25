// thread の claude の UserPromptSubmit の hook（launch.ts の threadLaunchSettings が --settings に組み立てる）。hook の入力を読み、
// 人の入力なら、中核の「入力が届いた」（core/src/lib/turn-events.ts の inputReceived）に、入力の id と入力を受けた時点の会話の記録の
// 大きさを渡す。何をなぜ書いて消すかは inputReceived。
//
// claude 自身がバックグラウンドで動かしたコマンドや subagent の終わりの知らせ（<task-notification> で始まる入力）では呼ばない。
// この入力でも hook は動く（Claude Code 2.1.337 で実測）が、人や coordinator からの続きの依頼ではない。消すと、done を報告した後に
// 知らせが届いた thread が、一覧で未報告（待ち）に出て、cleanup でも「done の後に追加の依頼」として残る（m-ai-player の t084）。
// バックグラウンドの subagent の結果の受け渡し（<agent-message で始まる入力。2.1.353〜2.1.358 の記録で確認）でも、同じ理由で呼ばない。
// この入力でも hook は動き、stdin には出どころを示す欄が無いので、本文の先頭で見分ける。ターンの合間に届くと記録には isMeta の
// user の行として書かれ、report は人の入力に数えないので、消すと次の人の入力まで何度報告しても印が置かれない（mods の t109・t116）。
// 見張りが prompt cache を延ばすために送る入力（[local-projects keepalive] で始まる。bin/thread-keepalive）でも、同じ理由で呼ばない。
//
// 会話の記録の大きさは inputReceived が input-id を書く前に測る。hook はその入力を記録に書く前に動く（2.1.355 で実測）ので、
// 測る時点が早まっても、記録に入力が渡ったかの判定は変わらない。
// stdout は claude への入力に足されるので、何も出さない。
// 入口は拡張子の無い prompt-submitted（threadLaunchSettings が hook の command にパスを名前で書く）で、import されたら動く。中身は
// このファイルにあるので、直すと動いている thread にも次の入力から効く
import { existsSync, statSync } from "node:fs";
import { inputReceived } from "../../../../core/src/lib/agent-api.ts";
import { MISSING_TRANSCRIPT, readPromptSubmittedInput } from "../hook-input.ts";
import { fromHuman } from "../transcript.ts";

function main(): number {
  const { dir, prompt, promptId, transcript } = readPromptSubmittedInput();
  if (!fromHuman(prompt)) return 0;
  // 測れなければ null を渡し、前の入力の大きさを残させない。新しい会話の最初の入力では記録がまだ無く、この入力より前に書かれた
  // ものは無いので 0
  let position: number | null;
  if (transcript === "") {
    console.error(`${MISSING_TRANSCRIPT}ので、入力を受けた時点の会話の記録の大きさを残していません`);
    position = null;
  } else if (!existsSync(transcript)) {
    position = 0;
  } else {
    try {
      position = statSync(transcript).size;
    } catch (e) {
      console.error(`prompt-submitted: ${(e as Error).message}`);
      position = null;
    }
  }
  const code = inputReceived({ dir, inputId: promptId, position });
  // 大きさを残せなかったのは失敗として claude の画面に出す（印とラベルは inputReceived が消している）
  return code === 0 && position === null ? 1 : code;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`prompt-submitted: ${(e as Error).message}`);
  process.exit(1);
}
