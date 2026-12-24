// thread の claude の UserPromptSubmit の hook（lib/launch-thread.ts の launchThread が --settings で渡す）。入力を受けた時点で前の報告は済んだ
// ことになるので、報告の印（report-current。lib/report-mark.ts の clearCurrentReport）を消す。消さないと、user が thread の画面に直接
// 答えて、thread が報告せずにターンを終えたとき、一覧が前の報告の見出しと要約を出したままになり、cleanup も done の後の続きの依頼に
// 気づかない。
//
// ただし、claude 自身がバックグラウンドで動かしたコマンドや subagent の終わりの知らせ（<task-notification> で始まる入力）では
// 消さない。この入力でも hook は動く（Claude Code 2.1.337 で実測）が、人や coordinator からの続きの依頼ではない。消すと、
// done を報告した後に知らせが届いた thread が、一覧で未報告（待ち）に出て、cleanup でも「done の後に追加の依頼」として残る
// （m-ai-player の t084。coordinator が許可待ちで報告が届かず、報告の送り直しをバックグラウンドで回し、その終わりの知らせで消えた）。
// バックグラウンドの subagent の結果の受け渡し（<agent-message で始まる入力。2.1.353〜2.1.358 の記録で確認）でも、同じ理由で消さない。
// この入力でも hook は動き、stdin には出どころを示す欄が無いので、本文の先頭で見分ける。ターンの合間に届くと記録には isMeta の
// user の行として書かれ、report は人の入力に数えないので、消すと次の人の入力まで何度報告しても印が置かれない（mods の t109・t116）。
// 見張りが prompt cache を延ばすために送る入力（[project-threads keepalive] か [local-projects keepalive] で始まる。bin/thread-keepalive）
// でも、同じ理由で消さない。目印は古い形と新しい形の両方を受け付ける（送る側が新しい形に移る間、どちらも届く）。
//
// 消す前に、入力の id を input-id に書く。前のターンの判定を後ろのプロセスで行う turn-stopped-judge が、次の入力が来ていることを
// 見分け、作業中の thread に done を付けない。順番を逆にすると、消した後・書く前に turn-stopped-judge が印を置き直し、入力に
// 気づかないまま残す。
//
// 同じく消す前に、入力を受けた時点の会話の記録の大きさを input-transcript-size に書く。report が、この入力が記録に渡る前に
// 報告しているか（作業中に送られた入力が順番待ちのまま、前の依頼の報告をしているか）を見分け、印を置かない。消した後に書くと、
// 間に動いた report が古い大きさで見て印を置き、続きの入力に気づかないまま残す。
//
// 入力は claude が stdin に渡す JSON（prompt に入力の本文、prompt_id に入力の id。会話の記録の promptId と同じ。transcript_path に
// 会話の記録のパス）。hook はその入力を記録に書く前に動く（2.1.355 で実測）。stdout は claude への入力に足されるので、何も出さない。
// 入口は拡張子の無い prompt-submitted（launchThread が hook の command にパスを名前で書く）で、import されたら動く。中身はこの
// ファイルにあるので、直すと動いている thread にも次の入力から効く
import { existsSync, rmSync, statSync } from "node:fs";
import { hostSelf, hostShowReport } from "../lib/host.ts";
import { claudeProjectDir, hookField, readHookInput } from "../lib/hook-input.ts";
import { clearCurrentReport, INPUT_ID_FILE, INPUT_SIZE_FILE, writeLine } from "../lib/report-mark.ts";

// 印を消さない入力の先頭。lib/transcript.ts の fromHuman（人の入力に数えない入力）とそろえる
const NOT_FROM_HUMAN = ["<task-notification>", "<agent-message", "[project-threads keepalive]", "[local-projects keepalive]"];

function main(): number {
  const dir = claudeProjectDir();
  const input = readHookInput();
  const prompt = hookField(input, "prompt");
  if (NOT_FROM_HUMAN.some((head) => prompt.startsWith(head))) return 0;
  const promptId = hookField(input, "prompt_id");
  const transcript = hookField(input, "transcript_path");
  // id と大きさを書けなくても（ディスクの空きが無いなど）印とラベルは消し、最後に失敗で終わる。ここで止めると、続きの作業を終えた
  // thread が報告済みに見え、cleanup の消せる側に入る
  let written = true;
  try {
    writeLine(`${dir}/${INPUT_ID_FILE}`, promptId);
  } catch (e) {
    console.error(`prompt-submitted: ${(e as Error).message}`);
    written = false;
  }
  // 大きさを測れなければ、前の入力の大きさを残さない（report は大きさが無ければ、入力が会話の記録に渡っているとみなして印を置く）。
  // 新しい会話の最初の入力では記録がまだ無く、この入力より前に書かれたものは無い
  const sizeFile = `${dir}/${INPUT_SIZE_FILE}`;
  if (transcript === "") {
    console.error("hook の入力に transcript_path が無いので、入力を受けた時点の会話の記録の大きさを残していません");
    rmSync(sizeFile, { force: true });
    written = false;
  } else if (!existsSync(transcript)) {
    try {
      writeLine(sizeFile, "0");
    } catch (e) {
      console.error(`prompt-submitted: ${(e as Error).message}`);
      written = false;
    }
  } else {
    try {
      writeLine(sizeFile, String(statSync(transcript).size));
    } catch (e) {
      console.error(`prompt-submitted: ${(e as Error).message}`);
      rmSync(sizeFile, { force: true });
      written = false;
    }
  }
  clearCurrentReport(dir);
  const self = hostSelf();
  if (self === null) return 1;
  const shown = hostShowReport(self);
  if (!shown.ok) return shown.code;
  return written ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`prompt-submitted: ${(e as Error).message}`);
  process.exit(1);
}
