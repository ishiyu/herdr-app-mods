// Tern のプラグイン（tern-plugin/）の静的な確かめ。プラグインは Tern（macOS のアプリ）の中でしか動かず CI で流せないので、
// 起こすプログラムが中核の pj の ls と answer だけであること（#32 の「呼ぶもの」）と、manifest の形を文から確かめる。
// 画面と操作は tern-plugin/tests/ のシナリオ（tern plugin test。手元で流す）
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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
