// threads/<id>/ を採番して作る。thread（start）と質問だけの行（ask）が同じ番号の列を使う。_lib.sh の new_thread_dir の写しで、
// start を移すまで bash の側も残る。採番は mkdir の成否で決める。並行して呼ばれても同じ id を取り合わない
import { existsSync, mkdirSync } from "node:fs";

// 取った id を返す。取れなければ _lib.sh の new_thread_dir と同じ文を stderr に出して null を返す
export function newThreadDir(projectDir: string): string | null {
  const threads = `${projectDir}/threads`;
  mkdirSync(threads, { recursive: true });
  for (let n = 1; n <= 999; n++) {
    const id = `t${String(n).padStart(3, "0")}`;
    // cleanup で片付けた thread の id は使い直さない。coordinator の会話に残る id で、別の thread を指してしまうため
    if (existsSync(`${threads}/.deleted/${id}`)) continue;
    try {
      mkdirSync(`${threads}/${id}`);
      return id;
    } catch {
      // _lib.sh の new_thread_dir と同じく、取れない理由を問わず次の番号を試し、取れなければ下の 1 文で失敗する
    }
  }
  console.error(`thread の id を採番できません: ${threads}`);
  return null;
}
