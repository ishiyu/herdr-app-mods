// thread の外の PR のマージ・close を、Workers（cloud-session-hub。クラウドのセッションと issue の状態を集める）の issue の表に書く。
// 中核の pr-watch が見つけたマージ・close を、monitor.ts の onOutsidePrsClosed から渡される。
// 書けなかった本文の控え（<project>/cloud-hub-pending。1 行に 1 件）の名前と形と、security・curl の呼び方は、取り込む前から
// 動いている見張りが残した控えを書き直し続けられるよう変えない
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { CHILD_MAX_BUFFER, isFileOrThrow, spawnFailure, writeLine } from "../../../core/src/lib/monitor-api.ts";
import { CLOUD_HUB_KEYCHAIN } from "./cloud-watch-config.ts";

// Workers の POST /v1/events の本文。kind は Workers が必ず求める欄で、issue の表の closed には使われない。
// umbrella の配下の issue を指す PR は実装の PR なので impl にする
export type HubBody = { kind: "impl"; stage: "merged" | "closed"; repo: string; issue: number; pr: unknown };

const headChars = (text: string, n: number): string => [...text].slice(0, n).join("");

// 書けなかった本文（Workers に届かない・Keychain を読めない）は cloud-hub-pending に残して次の呼び出しで書き直す（pr-watch は
// 控えからもう消したので、ここで残さないと失う）。断られた本文（400・413。形が違う）は書き直しても通らないので、理由を出して捨てる。
// トークンは引数に載せず（ps に出る）、curl の -H @- で stdin から渡す。fetch にしないのは、時間切れと状態の読み方を curl の
// --max-time と -w に任せたまま、テストの偽物の curl・security で書き込みを確かめるため
export function postToHub(projectDir: string, url: string, newBodies: HubBody[]): void {
  const pendingFile = `${projectDir}/cloud-hub-pending`;
  const bodies = [
    ...(isFileOrThrow(pendingFile) ? readFileSync(pendingFile, "utf8").split("\n").filter((line) => line !== "") : []),
    ...newBodies.map((body) => JSON.stringify(body)),
  ];
  if (bodies.length === 0) return;
  const failed: string[] = [];
  const security = spawnSync("security", ["find-generic-password", "-s", CLOUD_HUB_KEYCHAIN, "-w"], {
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    maxBuffer: CHILD_MAX_BUFFER,
  });
  const token = spawnFailure(security) === null ? security.stdout.replace(/\n+$/, "") : "";
  if (token === "") {
    console.error(
      `Keychain から Workers の手元用のトークン（サービス名 ${CLOUD_HUB_KEYCHAIN}）を読めないので、マージ・close を Workers に書けませんでした（次の呼び出しで書き直します）`,
    );
    failed.push(...bodies);
  } else {
    for (const body of bodies) {
      const curl = spawnSync(
        "curl",
        ["-sS", "--max-time", "10", "-H", "@-", "-H", "Content-Type: application/json", "--data-binary", body, "-w", "\n%{http_code}", `${url}/v1/events`],
        { input: `Authorization: Bearer ${token}\n`, stdio: ["pipe", "pipe", "pipe"], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER },
      );
      // 状態は -w が stdout の最後の行に出す。応答の本文はその前の行
      const stdout = (curl.stdout ?? "").replace(/\n+$/, "");
      const code = stdout.slice(stdout.lastIndexOf("\n") + 1);
      const response = stdout.lastIndexOf("\n") === -1 ? "" : stdout.slice(0, stdout.lastIndexOf("\n"));
      if (/^2..$/.test(code)) continue;
      if (code === "400" || code === "413") {
        console.error(`Workers が本文を断ったので、書き直さずに捨てます（${code}）: ${body} → ${response}`);
        continue;
      }
      const out = `${curl.stderr ?? ""}${stdout}`.replace(/\n+$/, "") || (spawnFailure(curl) ?? "");
      console.error(`マージ・close を Workers に書けませんでした（${code}。次の呼び出しで書き直します）: ${headChars(out, 200)}`);
      failed.push(body);
    }
  }
  if (failed.length > 0) writeLine(pendingFile, failed.join("\n"));
  else rmSync(pendingFile, { force: true });
}
