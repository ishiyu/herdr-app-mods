// thread の報告のうち、記録はしたが coordinator に送れなかったもの（threads/<id>/report-pending）を送り直す。
// report は status.json・報告の印・詳細の写しを書いてから送るので、coordinator が許可の確認や認証のダイアログで止まっていて
// hc send が断っても、記録は済んでいる。送信だけをここでやり直し、記録（status.json・報告の印・写し）には触らない。
// 見張り（bin/watch）が report-pending のある周期に呼ぶ。thread が同じ report を打ち直したときは report が呼ぶ。
// 見張りは起動したときのコードで動き続けるので、送り方を直したときに開き直さなくても効くよう、別のコマンドにしている。
// 入口は拡張子の無い resend-reports（watch と report がパスを名前で指すため）で、import されたら動く。
//
// report-pending は 3 行: 報告の時刻（status.json の at）・報告した thread の terminal・coordinator に送る 1 行。
// status.json の at と違う（その後に次の報告をした）か、引き継ぎで superseded になった報告は、送らずに消す。
// 本文は bin/report と同じく <hc from="<thread の terminal>"> で包む（lib/sender-mark.ts の signedBy）。
// coordinator には、thread が自分で送ったときと同じ形で届く。
//
// usage: resend-reports <project のフォルダ> [<thread の id>]
//   <thread の id>  その thread の分だけを送り直す。無ければ全 thread の分
// 終了コード: 送った・送るものが無い 0、送れずに残した 1
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { isAgentWith, sendKeepingDraft } from "../lib/agent/agent.ts";
import { usage } from "../lib/cli.ts";
import { localHourMinute, parseUtcStamp } from "../lib/clock.ts";
import { visibleNames } from "../lib/fs-glob.ts";
import { useHostOf } from "../lib/host.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { compareCodePoints, jqField, jqRawOrEmpty } from "../lib/jq.ts";
import { signedBy } from "../lib/sender-mark.ts";

const PENDING_NAME = "report-pending";

// 報告が今の報告（status.json の at）か。引き継いだ thread と、読めない status.json では今の報告は無い
function currentAt(dir: string): string {
  if (!isFileOrThrow(`${dir}/status.json`)) return "";
  try {
    const status = readProjectConfig(`${dir}/status.json`);
    return status.status === "superseded" ? "" : jqRawOrEmpty(status.at);
  } catch {
    // 読めない status.json の報告は古くなったものとして消す
    return "";
  }
}

// report-pending の行。一覧を作った後に、その thread の次の報告が消していたら（同じ秒の競合）、空の行として読み、
// 古くなった報告として扱って残りの thread の送り直しを続ける
function pendingLines(file: string): string[] {
  try {
    return readFileSync(file, "utf8").split("\n");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

function main(args: string[]): number {
  if (args.length < 1 || args.length > 2 || !isFileOrThrow(`${args[0]}/project.json`)) {
    usage(["<project のフォルダ> [<thread の id>]"], { exitCode: 2 });
  }
  const projectDir = resolve(args[0]);
  // 見張りから起こされ、coordinator の terminal の環境を受け継がないので、host は project.json で決める
  useHostOf(projectDir);
  let files: string[];
  if (args.length === 2) {
    const file = `${projectDir}/threads/${args[1]}/${PENDING_NAME}`;
    files = isFileOrThrow(file) ? [file] : [];
  } else {
    // bash の glob（threads/t*/report-pending）と同じく名前の順
    files = visibleNames(`${projectDir}/threads`)
      .filter((name) => name.startsWith("t"))
      .sort(compareCodePoints)
      .map((name) => `${projectDir}/threads/${name}/${PENDING_NAME}`)
      .filter(isFileOrThrow);
  }
  if (files.length === 0) return 0;

  const coordinator = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  const ready = coordinator !== "" && isAgentWith(coordinator, `${projectDir}/coordinator-prompt.md`) === "running";
  let failed = false;
  for (const file of files) {
    const dir = file.slice(0, file.lastIndexOf("/"));
    const id = dir.slice(dir.lastIndexOf("/") + 1);
    const [at = "", terminal = "", line = ""] = pendingLines(file);
    if (at === "" || terminal === "" || line === "" || at !== currentAt(dir)) {
      // 後の報告が coordinator に届いているか、届けるのはその報告の役目。古い報告を後から届けると、新しい報告と取り違える
      rmSync(file, { force: true });
      console.error(`${id} の送れなかった報告は、その後の報告か引き継ぎで古くなったので送りません`);
      continue;
    }
    if (!ready) {
      failed = true;
      continue;
    }
    const recorded = localHourMinute(parseUtcStamp(at));
    const text = signedBy(
      terminal,
      `${line} [local-projects] この報告は ${recorded} に記録したもので、coordinator が許可の確認などで止まっていて送れなかったため、後から送り直しました`,
    );
    if (sendKeepingDraft(coordinator, text)) {
      rmSync(file, { force: true });
      console.log(`${id} の報告（${recorded} に記録）を coordinator (${coordinator}) に送りました`);
    } else {
      failed = true;
    }
  }
  if (failed) {
    console.error("送れなかった報告を coordinator に送れませんでした（coordinator が動いていないか、許可の確認などで止まっている）。report-pending に残し、見張りが次の周期で送り直します");
    return 1;
  }
  return 0;
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`resend-reports: ${(e as Error).message}`);
  process.exit(1);
}
