// クラウドのセッションの知らせの常駐の読む先と Workers の URL の設定（src/lib/cloud-watch-config.ts）。読み方は、消した _lib.sh の
// cloud_watch_source・cloud_hub_url と同じ。open がこれで常駐を起動するかを決める振る舞いは tests/run.sh の
// test_open_starts_cloud_watch_by_source、pr-watch が Workers に書くかは test_pr_watch_*_cloud_hub*
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudHubConfigFile, cloudHubUrl, cloudWatchConfigFile, cloudWatchSource } from "../src/lib/cloud-watch-config.ts";

const saved = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, HOME: process.env.HOME };
let t = "";
let errors: string[] = [];
const originalError = console.error;

beforeEach(() => {
  t = mkdtempSync(join(tmpdir(), "cloud-watch-config-"));
  process.env.XDG_CONFIG_HOME = join(t, "config");
  errors = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.join(" "));
  };
});

afterEach(() => {
  console.error = originalError;
  chmodSync(t, 0o755);
  rmSync(t, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function writeConfig(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

test("設定のパスは XDG_CONFIG_HOME（無いか空なら $HOME/.config）から呼ぶたびに決める", () => {
  assert.equal(cloudWatchConfigFile(), join(t, "config", "local-projects", "cloud-watch.conf"));
  assert.equal(cloudHubConfigFile(), join(t, "config", "cloud-session-hub", "config"));
  process.env.XDG_CONFIG_HOME = "";
  process.env.HOME = "/home/u";
  assert.equal(cloudWatchConfigFile(), "/home/u/.config/local-projects/cloud-watch.conf");
  assert.equal(cloudHubConfigFile(), "/home/u/.config/cloud-session-hub/config");
});

test("読む先の設定が無い・SOURCE= の行が無い・値が空なら github", () => {
  assert.equal(cloudWatchSource(), "github");
  writeConfig(cloudWatchConfigFile(), "# コメントだけ\n");
  assert.equal(cloudWatchSource(), "github");
  writeConfig(cloudWatchConfigFile(), "SOURCE=  \n");
  assert.equal(cloudWatchSource(), "github");
  assert.deepEqual(errors, []);
});

test("行の先頭の空白を除いて SOURCE= で始まる最後の行を使い、値の前後の空白を除く。改行で終わらない最後の行も読む", () => {
  writeConfig(cloudWatchConfigFile(), "SOURCE=github\n \tSOURCE=\u3000workers \r\n");
  assert.equal(cloudWatchSource(), "workers");
  writeConfig(cloudWatchConfigFile(), "SOURCE=workers\nSOURCE=github");
  assert.equal(cloudWatchSource(), "github");
  // # で始まる行は SOURCE= で始まらないので読まない
  writeConfig(cloudWatchConfigFile(), "SOURCE=workers\n# SOURCE=github\n");
  assert.equal(cloudWatchSource(), "workers");
  // 名前と = の間の空白は許さない
  writeConfig(cloudWatchConfigFile(), "SOURCE = workers\n");
  assert.equal(cloudWatchSource(), "github");
});

test("値が github・workers でなければ、設定のパスと値を出して null。大文字小文字も区別する", () => {
  writeConfig(cloudWatchConfigFile(), "SOURCE=ntfy\n");
  assert.equal(cloudWatchSource(), null);
  writeConfig(cloudWatchConfigFile(), "SOURCE=Workers\n");
  assert.equal(cloudWatchSource(), null);
  assert.deepEqual(errors, [
    `${cloudWatchConfigFile()} の SOURCE= は github か workers: 'ntfy'`,
    `${cloudWatchConfigFile()} の SOURCE= は github か workers: 'Workers'`,
  ]);
});

// pr-watch は、常駐だけが使う判定の時間（cloud-watch/common.ts の readWatchConfig）の誤りでは、Workers への書き込みをやめない
test("同じファイルの判定の時間の誤りでは、読む先は決まる", () => {
  writeConfig(cloudWatchConfigFile(), "SOURCE=workers\nNO_START_MIN=abc\n");
  assert.equal(cloudWatchSource(), "workers");
  assert.deepEqual(errors, []);
});

test("読む先の設定を読めなければ、理由を出して null（github とみなして常駐を起動しない）", { skip: process.getuid?.() === 0 }, () => {
  writeConfig(cloudWatchConfigFile(), "SOURCE=github\n");
  chmodSync(cloudWatchConfigFile(), 0o000);
  assert.equal(cloudWatchSource(), null);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /cloud-watch\.conf を読めません: .*EACCES/);
});

test("Workers の URL は URL= で始まる最後の行の値から末尾の / を 1 つだけ除く", () => {
  writeConfig(cloudHubConfigFile(), "URL=https://old.example.invalid\nURL=https://hub.example.invalid//\n");
  assert.equal(cloudHubUrl(), "https://hub.example.invalid/");
  writeConfig(cloudHubConfigFile(), "URL=https://hub.example.invalid");
  assert.equal(cloudHubUrl(), "https://hub.example.invalid");
  // 先頭に空白がある行は URL= で始まらないので読まない
  writeConfig(cloudHubConfigFile(), "URL=https://a.example.invalid\n URL=https://b.example.invalid\n");
  assert.equal(cloudHubUrl(), "https://a.example.invalid");
});

test("Workers の設定が無い・URL= の行が無い・値が空（/ だけを含む）なら null", () => {
  assert.equal(cloudHubUrl(), null);
  writeConfig(cloudHubConfigFile(), "TOKEN=x\n");
  assert.equal(cloudHubUrl(), null);
  writeConfig(cloudHubConfigFile(), "URL=\n");
  assert.equal(cloudHubUrl(), null);
  writeConfig(cloudHubConfigFile(), "URL=/\n");
  assert.equal(cloudHubUrl(), null);
  assert.deepEqual(errors, []);
});

test("Workers の設定を読めなければ、理由を出して null", { skip: process.getuid?.() === 0 }, () => {
  writeConfig(cloudHubConfigFile(), "URL=https://hub.example.invalid\n");
  chmodSync(cloudHubConfigFile(), 0o000);
  assert.equal(cloudHubUrl(), null);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /cloud-session-hub\/config を読めません: .*EACCES/);
});
