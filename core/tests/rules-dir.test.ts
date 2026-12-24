// 全 project 共通の決まりのフォルダ（src/lib/rules-dir.ts）。open・start が prompt に書く {rules_dir} は tests/run.sh の
// test_open_creates_project_and_starts_coordinator など
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { rulesDir } from "../src/lib/rules-dir.ts";

const saved = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, HOME: process.env.HOME };

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("XDG_CONFIG_HOME があればその下の local-projects", () => {
  process.env.XDG_CONFIG_HOME = "/x/config";
  process.env.HOME = "/home/u";
  assert.equal(rulesDir(), "/x/config/local-projects");
});

test("XDG_CONFIG_HOME が無いか空なら $HOME/.config の下（bash の ${X:-…} と同じ）", () => {
  process.env.HOME = "/home/u";
  delete process.env.XDG_CONFIG_HOME;
  assert.equal(rulesDir(), "/home/u/.config/local-projects");
  process.env.XDG_CONFIG_HOME = "";
  assert.equal(rulesDir(), "/home/u/.config/local-projects");
});

test("呼ぶたびに環境から決める", () => {
  process.env.XDG_CONFIG_HOME = "/a";
  assert.equal(rulesDir(), "/a/local-projects");
  process.env.XDG_CONFIG_HOME = "/b";
  assert.equal(rulesDir(), "/b/local-projects");
});
