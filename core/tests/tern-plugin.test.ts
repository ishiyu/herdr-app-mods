// Tern のプラグイン（tern-plugin/）の静的な確かめ。プラグインは Tern（macOS のアプリ）の中でしか動かず CI で流せないので、
// 起こすプログラムが中核の pj の ls と answer だけであること（#32 の「呼ぶもの」）、thread の画面を開く経路（ブロックの cx:open →
// window の route.link → 新しいタブの pj attach。#161）が自分の URL だけを受けて pj attach だけを走らせること、manifest の形を文から確かめる。
// 画面と操作は tern-plugin/tests/ のシナリオ（tern plugin test。手元で流す）
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TABS, tabColorOf } from "../src/state.js";

const DIR = fileURLToPath(new URL("../../tern-plugin/", import.meta.url));
const LUAU = ["host.luau", "window.luau"];

type Source = { code: string; strings: string[] };

// Luau の文からコメントを除いた文と、文字列のリテラルの中身を返す。"--json" のような文字列の中の -- をコメントと読まないよう、
// 文字列（"…"・'…'・`…`）とコメント（-- から行末、--[[ … ]]）を先頭から 1 つずつ読む
function sourceOf(text: string): Source {
  let code = "";
  const strings: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("--[[", i)) {
      const end = text.indexOf("]]", i);
      i = end === -1 ? text.length : end + 2;
    } else if (text.startsWith("--", i)) {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (text[i] === '"' || text[i] === "'" || text[i] === "`") {
      const quote = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== quote) j += text[j] === "\\" ? 2 : 1;
      strings.push(text.slice(i + 1, j));
      code += text.slice(i, j + 1);
      i = j + 1;
    } else {
      code += text[i];
      i += 1;
    }
  }
  return { code, strings };
}

function read(name: string): Source {
  return sourceOf(readFileSync(`${DIR}${name}`, "utf8"));
}

test("プラグインが起こすプログラムは pj だけで、サブコマンドは spawn の ls と run の answer の 2 か所だけ", () => {
  const calls: string[] = [];
  let processCalls = 0;
  for (const name of LUAU) {
    const { code } = read(name);
    processCalls += code.match(/tern\.process\.\w+/g)?.length ?? 0;
    for (const m of code.matchAll(/tern\.process\.(run|spawn)\s*\(\s*\{([^}]*)\}/g)) {
      const [program, sub] = m[2].split(",").map((x) => x.trim());
      calls.push(`${name} ${m[1]} ${program} ${sub}`);
    }
  }
  assert.deepEqual(calls, ['host.luau spawn PJ "ls"', 'host.luau run PJ "answer"']);
  // argv を表で直に渡さない呼び出し（tern.process.run(argv) など）や、ほかの関数が無い
  assert.equal(processCalls, calls.length);
});

test("pj は tern.plugin.dir（link した元のフォルダ）から repo の中の core/src/bin/pj を指し、PATH に頼らない", () => {
  const { code } = read("host.luau");
  assert.match(code, /^local PJ = tern\.plugin\.dir \.\. "\/\.\.\/core\/src\/bin\/pj"$/m);
  assert.ok(existsSync(`${DIR}../core/src/bin/pj`));
  // 起こしたプロセスには login shell の PATH が渡る（#32 の試し）ので、env で PATH を渡さない
  assert.doesNotMatch(code, /\benv\s*=/);
});

test("hc・Herdr・Tern の CLI を起こす文字列と、pane に打ち込む呼び出しが無い", () => {
  for (const name of LUAU) {
    const { code, strings } = read(name);
    for (const s of strings) {
      assert.doesNotMatch(s, /^\s*(hc|herdr[\w-]*|tern)(\s|$)/, `${name} の文字列「${s}」`);
    }
    assert.doesNotMatch(code, /tern\.pane\.write|:run\s*\(/, name);
  }
});

// ブロックはタブを開けず、ブロックのプロセスには tty が無いので、thread の画面は window 側が新しいタブの pj attach で開く。
// route.link はほかのプラグインや Tern の既定のリンクを奪わないよう、自分の scheme（tern-<plugin の id>:）の attach だけを受ける
test("ブロックの cx:open は tern-local-projects:attach? の URL だけを渡し、window の route.link はその URL だけを受けて新しいタブで pj attach を走らせる", () => {
  const host = read("host.luau");
  const opens = [...host.code.matchAll(/cx:open\(\s*`([^`]*)`/g)].map((m) => m[1]);
  assert.equal(host.code.match(/cx:open\(/g)?.length, opens.length, "テンプレートの文字列でない cx:open がある");
  assert.deepEqual(opens, ["tern-local-projects:attach?project={percentEncoded(state.project :: string)}&id={row.id}"]);

  const window = read("window.luau");
  assert.equal(window.code.match(/tern\.route\.link\(/g)?.length, 1);
  assert.doesNotMatch(window.code, /tern\.route\.open\(/);
  // 受ける URL は先頭から自分の scheme の attach に限り、それ以外は nil（次の route へ）
  assert.ok(window.strings.includes("^tern%-local%-projects:attach%?(.*)$"), JSON.stringify(window.strings));
  assert.match(window.code, /if query == nil then\s*return nil\s*end/);
  // id は pj attach が受ける形だけを通す
  assert.ok(window.strings.includes("^t%d+$"));
  // 新しいタブで走らせるのは repo の pj の attach だけ
  assert.match(window.code, /^local PJ = tern\.plugin\.dir \.\. "\/\.\.\/core\/src\/bin\/pj"$/m);
  // 引数の表は 1 行に書く（command のテンプレートの中にも { } がある）
  const tabs = [...window.code.matchAll(/cx\.layout:new_tab\(\{(.*)\}\)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(tabs, ["cwd = dir, command = `{shellWord(PJ)} attach {shellWord(dir)} {shellWord(id)}`"]);
  assert.equal(window.code.match(/cx\.layout:/g)?.length, 1, "new_tab のほかに layout を動かしている");
});

test("plugin.toml の id が Tern の manifest の形に合い、ブロック list はパレットに出ず、host と window のファイルがある", () => {
  const toml = readFileSync(`${DIR}plugin.toml`, "utf8");
  const [top, ...blocks] = toml.split(/^\[\[blocks\]\]$/m);
  const field = (text: string, key: string) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(text)?.[1];
  assert.match(field(top, "id") ?? "", /^[a-z][a-z0-9-]{0,31}$/);
  assert.equal(field(top, "id"), "local-projects");
  for (const key of ["host", "window"]) {
    const file = field(top, key);
    assert.ok(file && existsSync(`${DIR}${file}`), `${key} = ${file}`);
  }
  const list = blocks.filter((b) => field(b, "id") === "list");
  assert.equal(list.length, 1);
  // 開き方はパレットのコマンド（window.luau の open）1 つにする
  assert.match(list[0], /^palette\s*=\s*false$/m);
  // window.luau が開くブロックの kind は <plugin の id>.<block の id>
  assert.match(read("window.luau").code, /cx:new_block\("local-projects\.list",/);
});

// host.luau の TAB_TONE は state.js の TAB_COLOR を Tern の tone に置き換えた写しなので、タブの色を変えたときに片方だけ直すと
// Herdr アプリの一覧と Tern の一覧で色の意味がずれる
test("host.luau のタブの tone は、中核のタブの色（tabColorOf）を Tern の状態の色に置き換えたもの", () => {
  const { code } = read("host.luau");
  const body = /^local TAB_TONE\b[^=]*=\s*\{([^}]*)\}/m.exec(code)?.[1];
  assert.ok(body !== undefined, "host.luau に TAB_TONE が無い");
  const tones = Object.fromEntries([...body.matchAll(/\["([^"]+)"\]\s*=\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const toneOf: Record<string, string> = { blocked: "error", working: "warning", ansi2: "success" };
  assert.deepEqual(tones, Object.fromEntries(TABS.map((tab) => [tab, toneOf[tabColorOf(tab)]])));
});

// host.luau の GROUP_TONE は herdr-mod/src/main.js の COLOR（見出しの印の色）を Tern の tone に置き換えた写しなので、見出しを
// 足したり色を変えたりしたときに片方だけ直すと、Herdr アプリの一覧と Tern の一覧で見出しの色の意味がずれる。
// main.js は herdr を import するので読み込まず、文から取り出す
test("host.luau の見出しの tone は、Herdr アプリの一覧の mod の見出しの色（COLOR）を Tern の色に置き換えたもの", () => {
  const { code } = read("host.luau");
  const body = /^local GROUP_TONE\b[^=]*=\s*\{([^}]*)\}/m.exec(code)?.[1];
  assert.ok(body !== undefined, "host.luau に GROUP_TONE が無い");
  const tones = Object.fromEntries([...body.matchAll(/\["([^"]+)"\]\s*=\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const mod = readFileSync(`${DIR}../herdr-mod/src/main.js`, "utf8");
  const color = /^const COLOR = \{([^}]*)\};/m.exec(mod)?.[1];
  assert.ok(color !== undefined, "herdr-mod/src/main.js に COLOR が無い");
  const colors = [...color.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]);
  assert.ok(colors.length > 0, "COLOR の項目を読めない");
  const toneOf: Record<string, string> = { blocked: "error", working: "warning", idle: "info", done: "success", dim: "muted" };
  assert.deepEqual(tones, Object.fromEntries(colors.map(([group, name]) => [group, toneOf[name]])));
});

// manifest の styles は window 全体に効く（Tern は範囲を絞らない）ので、範囲を絞らない規則は Tern の画面やほかのブロックの見た目を変える
const REGION = ".sf-region[data-surface='plugin.local-projects.list']";

test("plugin.toml の styles が挙げるファイルがあり、どの規則のセレクタも一覧のブロックの region で始まる", () => {
  const toml = readFileSync(`${DIR}plugin.toml`, "utf8");
  const [top] = toml.split(/^\[\[blocks\]\]$/m);
  const list = /^styles\s*=\s*\[([^\]]*)\]/m.exec(top)?.[1];
  assert.ok(list !== undefined, "plugin.toml の最上位に styles が無い");
  const files = [...list.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(files, ["list.css"]);
  for (const file of files) {
    assert.ok(existsSync(`${DIR}${file}`), file);
    const css = readFileSync(`${DIR}${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    // { の前がセレクタ、} までが宣言。@media などで入れ子にしても、中の規則のセレクタを読む。@import などの文は次の規則の
    // セレクタの頭に付くので、@ で始まるものとして落とす
    const selectors = [...css.matchAll(/([^{}]*)\{[^{}]*\}/g)].map((m) => m[1].trim());
    assert.ok(selectors.length > 0, `${file} に規則が無い`);
    for (const selector of selectors) {
      assert.doesNotMatch(selector, /^@/, `${file} の「${selector}」`);
      for (const part of selector.split(",")) {
        assert.ok(part.trim().startsWith(REGION), `${file} の「${part.trim()}」が ${REGION} で始まらない`);
        // 兄弟結合子（~ +）は region の後ろにある別のブロックの region を指せる
        assert.doesNotMatch(part.trim().slice(REGION.length), /^\s*[~+]/, `${file} の「${part.trim()}」が region の外を指す`);
      }
    }
  }
});
