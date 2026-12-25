// 監視の部品を回す中核の処理（src/lib/monitor.ts の startMonitorDaemons・tellOutsidePrsClosed・monitorChecks）が、登録を読めない・
// 部品が投げたときも止まらずに理由を出して進むこと。open が coordinator を開けなくならないように、pr-watch が PR の知らせを失わない
// ように、見張りが止まらないように。
// 本物の登録（monitor/monitors.json）の claude-cloud を通した振る舞いは tests/run.sh（test_open_starts_cloud_watch_by_source・
// test_pr_watch_*_cloud_hub*・test_pr_watch_tells_prs_when_monitor_throws）で、overdue を通した振る舞いは tests/run.sh の
// test_watch_*（遅れ・止まりの知らせ）で確かめる
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { monitorChecks, startMonitorDaemons, tellOutsidePrsClosed, type Monitor, type MonitorTick, type OutsidePrClosed } from "../src/lib/monitor.ts";

let errors: string[] = [];
const originalError = console.error;
beforeEach(() => {
  errors = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(" "));
  };
});
afterEach(() => {
  console.error = originalError;
});

const unreadable = (): never => {
  throw new Error("登録ファイル monitor/monitors.json を読めません");
};

test("open: 登録を読めなければ理由を出し、何も起動しない", () => {
  const started: string[][] = [];
  startMonitorDaemons("/p", "42", (argv) => (started.push(argv), true), unreadable);
  assert.deepEqual(started, []);
  assert.deepEqual(errors, ["監視の部品の登録を読めないので、監視の常駐を起動しません: 登録ファイル monitor/monitors.json を読めません"]);
});

test("open: 部品が投げても理由を出し、後ろの部品の常駐は起動する。起動しない理由・起動できなかった文も出す", () => {
  const started: string[][] = [];
  const registered: { name: string; monitor: Monitor }[] = [
    {
      name: "broken",
      monitor: {
        daemon: () => {
          throw new Error("設定が壊れている");
        },
      },
    },
    { name: "no-daemon", monitor: {} },
    { name: "skipped", monitor: { daemon: () => ({ skip: "設定が無いので起動しません" }) } },
    { name: "fails", monitor: { daemon: () => ({ argv: ["/m/fails", "/p", "42"], failed: "fails を起動できません" }) } },
    { name: "ok", monitor: { daemon: (projectDir, pid) => ({ argv: ["/m/ok", projectDir, pid], failed: "ok を起動できません" }) } },
  ];
  startMonitorDaemons("/p", "42", (argv) => (started.push(argv), argv[0] !== "/m/fails"), () => registered);
  assert.deepEqual(started, [
    ["/m/fails", "/p", "42"],
    ["/m/ok", "/p", "42"],
  ]);
  assert.deepEqual(errors, [
    "監視の部品 broken の常駐を決められないので、起動しません: 設定が壊れている",
    "設定が無いので起動しません",
    "fails を起動できません",
  ]);
});

const CLOSED: OutsidePrClosed[] = [{ repo: "o/r", issue: 12, pr: 80, merged: true }];

test("pr-watch: 登録を読めなければ理由を出して戻る", () => {
  tellOutsidePrsClosed("/p", CLOSED, unreadable);
  assert.deepEqual(errors, [
    "監視の部品の登録を読めないので、thread の外の PR のマージ・close を渡せませんでした: 登録ファイル monitor/monitors.json を読めません",
  ]);
});

test("pr-watch: 部品が投げても理由を出し、後ろの部品にも渡す。受け口の無い部品は飛ばす", () => {
  const received: [string, OutsidePrClosed[]][] = [];
  const registered: { name: string; monitor: Monitor }[] = [
    {
      name: "broken",
      monitor: {
        onOutsidePrsClosed: () => {
          throw new Error("書けない");
        },
      },
    },
    { name: "no-handler", monitor: {} },
    { name: "ok", monitor: { onOutsidePrsClosed: (projectDir, closed) => void received.push([projectDir, closed]) } },
  ];
  tellOutsidePrsClosed("/p", CLOSED, () => registered);
  assert.deepEqual(received, [["/p", CLOSED]]);
  assert.deepEqual(errors, ["監視の部品 broken が thread の外の PR のマージ・close を扱えませんでした: 書けない"]);
});

test("見張り: 登録を読めなければ理由を出し、確かめを返さない", () => {
  assert.deepEqual(monitorChecks(unreadable), []);
  assert.deepEqual(errors, [
    "監視の部品の登録を読めないので、監視の部品の周期ごとの確かめを回しません: 登録ファイル monitor/monitors.json を読めません",
  ]);
});

test("見張り: 確かめを登録の順、部品の中では並びの順に平らにする。checks の無い部品は飛ばす", () => {
  const ran: string[] = [];
  const check = (name: string) => ({ name, run: (tick: MonitorTick) => void ran.push(`${name} ${tick.projectDir}`) });
  const registered: { name: string; monitor: Monitor }[] = [
    { name: "first", monitor: { checks: [check("a1"), check("a2")] } },
    { name: "no-checks", monitor: { daemon: () => ({ skip: "起動しません" }) } },
    { name: "empty", monitor: { checks: [] } },
    { name: "second", monitor: { checks: [check("b1")] } },
  ];
  const checks = monitorChecks(() => registered);
  assert.deepEqual(
    checks.map((c) => c.name),
    ["a1", "a2", "b1"],
  );
  for (const c of checks) c.run({ projectDir: "/p", now: 0, inCharge: () => true });
  assert.deepEqual(ran, ["a1 /p", "a2 /p", "b1 /p"]);
  assert.deepEqual(errors, []);
});
