// クラウドのセッション（claude.ai の自動実装など）の着手・終わりを、この project が呼んだ分だけ coordinator に 1 行で知らせる常駐。
// coordinator が gh を繰り返し見るループの代わり。知らせは bin/cloud-notice が送る（送れなければ残して送り直す）。
//
// 読む先は手元の設定 ~/.config/local-projects/cloud-watch.conf の SOURCE= で選ぶ（plugin にも対象の repo にも書かない）:
//   github（既定）: クラウドの自動実装が GitHub に残すラベルと PR を REST で読む（../cloud-watch/github.ts）。Workers は使わない
//   workers       : Cloudflare Workers（cloud-session-hub）から WebSocket で出来事を受ける（../cloud-watch/workers.ts）
// 同じファイルの POLL_SEC・NO_START_MIN・NO_END_MIN・GIVE_UP_MIN で GitHub の見回りの間隔と判定の時間を変えられる（既定は
// ../lib/cloud-watch-config.ts の DEFAULTS）。設定の値が決めた形でなければ起動しない。
//
// open が coordinator の terminal の子として起動し、coordinator の claude の PID を渡す（bin/watch と同じ。理由はそちらの先頭）。
// その PID のプロセスが終わったら終わる。coordinator が止まっていた間の変化は、次に開いたときに読み直して知らせる。
// 同じ project の常駐は 1 本にする（読む先に依らない）。起動したら、前の常駐が動いていれば止めて、PID を project の
// cloud-watch.pid に書く。cloud-watch.pid が自分の PID でなくなった常駐は終わる。
// 入口は cloud-watch.mjs（open の起動の引数・前の常駐の見分け（ps の /cloud-watch.mjs <project> ）が名前で指すため）で、
// import されたら動く。
//
// usage: cloud-watch.mjs <project のフォルダ> <coordinator の PID>
//        cloud-watch.mjs --once <project のフォルダ>   GitHub を 1 回だけ見回って終わる（試しと手での確かめ用。読む先が github のときだけ）
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "../cloud-watch/common.ts";
import { prepareGithub } from "../cloud-watch/github.ts";
import { prepareWorkers } from "../cloud-watch/workers.ts";
import { CHILD_MAX_BUFFER } from "../lib/child-process.ts";
import { readWatchConfig, type WatchConfig } from "../lib/cloud-watch-config.ts";

const USAGE = "usage: cloud-watch.mjs <project のフォルダ> <coordinator の PID>\n       cloud-watch.mjs --once <project のフォルダ>";
const argv = process.argv.slice(2);
const ONCE = argv[0] === "--once";
const [PROJECT_ARG, PID_ARG] = ONCE ? [argv[1], undefined] : argv;
if (
  !PROJECT_ARG ||
  argv.length !== 2 ||
  (!ONCE && !/^[0-9]+$/.test(PID_ARG ?? "")) ||
  !existsSync(join(PROJECT_ARG, "project.json"))
) {
  console.error(USAGE);
  process.exit(1);
}
const PROJECT_DIR = resolve(PROJECT_ARG);
const BIN = dirname(fileURLToPath(import.meta.url));
const PID_FILE = join(PROJECT_DIR, "cloud-watch.pid");
// coordinator と cloud-watch.pid を確かめる間隔（秒）。どちらもプロセスを起動せずに確かめる
const OWNER_CHECK_SEC = 5;

let cfg: WatchConfig;
try {
  cfg = readWatchConfig();
} catch (e) {
  console.error(`${(e as Error).message}。クラウドのセッションの知らせの常駐を起動しません`);
  process.exit(1);
}

if (ONCE) {
  if (cfg.SOURCE !== "github") {
    console.error(`--once は読む先が github のときだけ使えます（いまの SOURCE=${cfg.SOURCE}）`);
    process.exit(1);
  }
  try {
    await prepareGithub({ bin: BIN, projectDir: PROJECT_DIR, cfg }).once();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  process.exit(0);
}

// 読む先の用意は、前の常駐を止める前に済ませる（設定の足りない常駐が、動いている常駐を止めないように）
const start =
  cfg.SOURCE === "workers" ? prepareWorkers({ bin: BIN, projectDir: PROJECT_DIR }) : prepareGithub({ bin: BIN, projectDir: PROJECT_DIR, cfg }).start;
if (!start) process.exit(1);

// --- 1 本にする

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // 別のユーザーのプロセス（PID が使い回された）でも、生きてはいる
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
const readPid = (): number => {
  try {
    return Number(readFileSync(PID_FILE, "utf8").trim()) || 0;
  } catch {
    return 0;
  }
};

// 同じ project の前の常駐が動いていれば止める。cloud-watch.pid の PID はほかのプロセスに使い回されることがあるので、
// ps で同じ project の常駐と確かめてから止める。hc の子の常駐は自分のプロセスグループの先頭なので、グループごと止め、
// 動いている cloud-notice も残さない。先頭でなければ常駐だけを止める
// bun が動かすこの版も、node が動かしていた版も、ps の行に「/cloud-watch.mjs <project の引数> 」が入る
function replacePrevious(): void {
  const previous = readPid();
  if (previous && previous !== process.pid && alive(previous)) {
    let command = "";
    try {
      command = execFileSync("ps", ["-o", "command=", "-p", String(previous)], { encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER });
    } catch {
      // 確かめる間に終わった
    }
    if (command.includes(`/cloud-watch.mjs ${PROJECT_ARG} `)) {
      try {
        process.kill(-previous);
      } catch {
        try {
          process.kill(previous);
        } catch {
          // 自分で終わっていれば、止める目的は果たしている
        }
      }
    }
  }
  writeFileSync(PID_FILE, `${process.pid}\n`);
}

// --- 起動

const COORDINATOR_PID = Number(PID_ARG);
// terminal の題名を出す（bin/watch と同じ。名前の無い hc の子は、一覧で題名か program 名で出る）
process.stdout.write(`\x1b]0;${basename(PROJECT_DIR)}/見張り クラウドのセッションを知らせる\x07`);

replacePrevious();
setInterval(() => {
  if (!alive(COORDINATOR_PID)) {
    log("coordinator が終わったので終わります");
    process.exit(0);
  }
  if (readPid() !== process.pid) {
    log("別の常駐に替わったので終わります");
    process.exit(0);
  }
}, OWNER_CHECK_SEC * 1000);
start();
