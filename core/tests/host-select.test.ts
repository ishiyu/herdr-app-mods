// 中核の host.ts の、host の実装の選び方（detectedHostName・useHost・useHostOf と、どれも呼ばずに host* を呼んだとき）。
// repo の直下の host/hosts.json は本物の実装を並べるので、使い捨てのフォルダに host.ts・registry.ts・project-config.ts の写しと、
// 環境変数で detect が決まる偽の host を 2 つ（a が先）登録した host/hosts.json を置き、子のプロセスで写しの host.ts を呼ぶ
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LIB = fileURLToPath(new URL("../src/lib/", import.meta.url));

// 偽の host。<NAME>_HERE が空でなければ自分の terminal の中にいる。usePlace で渡された場所を globalThis.places に [名前, 場所] で足す
function fakeHost(name: string): string {
  return (
    `export default { HOST_SESSION_LABEL: "s", detect: () => (process.env.${name.toUpperCase()}_HERE ?? "") !== "", hostName: () => "${name}",\n` +
    `  usePlace: (place) => (globalThis.places ??= []).push(["${name}", place]) };\n`
  );
}

// 写しの repo で body を流し、body が返した値（投げたら { error: <理由> }）を返す。project のフォルダは <repo>/project で、
// project.json を渡せば置く
function selectInFakeRepo(body: string, options: { env?: Record<string, string>; projectJson?: string } = {}): unknown {
  const repo = mkdtempSync(join(tmpdir(), "host-select-"));
  mkdirSync(join(repo, "core/src/lib"), { recursive: true });
  for (const name of ["host.ts", "registry.ts", "project-config.ts"]) copyFileSync(join(LIB, name), join(repo, "core/src/lib", name));
  for (const name of ["a", "b"]) {
    mkdirSync(join(repo, `host/src/${name}`), { recursive: true });
    writeFileSync(join(repo, `host/src/${name}/host.ts`), fakeHost(name));
  }
  writeFileSync(
    join(repo, "host/hosts.json"),
    JSON.stringify([
      { name: "a", module: "src/a/host.ts" },
      { name: "b", module: "src/b/host.ts" },
    ]),
  );
  mkdirSync(join(repo, "project"));
  if (options.projectJson !== undefined) writeFileSync(join(repo, "project/project.json"), options.projectJson);
  const out = join(repo, "result");
  writeFileSync(
    join(repo, "call.ts"),
    `import { writeFileSync } from "node:fs";\n` +
      `import { detectedHostName, hostName, useHost, useHostOf } from ${JSON.stringify(join(repo, "core/src/lib/host.ts"))};\n` +
      `const project = ${JSON.stringify(join(repo, "project"))};\n` +
      `let result;\ntry {\n  result = (() => {\n${body}\n  })();\n} catch (e) {\n  result = { error: e.message };\n}\n` +
      `writeFileSync(${JSON.stringify(out)}, JSON.stringify(result));\n`,
  );
  const { A_HERE: _a, B_HERE: _b, ...env } = process.env;
  const child = spawnSync(process.execPath, [join(repo, "call.ts")], { encoding: "utf8", env: { ...env, ...options.env } });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(readFileSync(out, "utf8"));
}

test("detectedHostName は登録の順に detect を聞き、最初に当たった実装の名前を返す", () => {
  assert.equal(selectInFakeRepo("return detectedHostName();", { env: { B_HERE: "1" } }), "b");
  assert.equal(selectInFakeRepo("return detectedHostName();", { env: { A_HERE: "1" } }), "a");
  // 両方の terminal の中（Tern の pane の中で hc を動かすなど）なら先の方
  assert.equal(selectInFakeRepo("return detectedHostName();", { env: { A_HERE: "1", B_HERE: "1" } }), "a");
});

test("detectedHostName はどの detect も当たらなければ登録の先頭の名前を返す", () => {
  assert.equal(selectInFakeRepo("return detectedHostName();"), "a");
});

test("useHost・useHostOf を呼ばずに host* を呼ぶと、detectedHostName の実装を使う", () => {
  assert.equal(selectInFakeRepo("return hostName();", { env: { B_HERE: "1" } }), "b");
  assert.equal(selectInFakeRepo("return hostName();"), "a");
});

test("useHostOf は project.json の host の実装を使い、その名前を返す。環境の detect には依らない", () => {
  assert.deepEqual(selectInFakeRepo("return [useHostOf(project), hostName()];", { projectJson: '{"name":"demo","host":"b"}' }), ["b", "b"]);
  assert.deepEqual(
    selectInFakeRepo("return [useHostOf(project), hostName()];", { projectJson: '{"name":"demo","host":"a"}', env: { B_HERE: "1" } }),
    ["a", "a"],
  );
});

// host の欄ができる前に開いた project は、そのとき先頭だった実装で開いている
test("useHostOf は project.json に host の欄が無ければ、環境に依らず登録の先頭の実装を使う", () => {
  assert.deepEqual(selectInFakeRepo("return [useHostOf(project), hostName()];", { projectJson: '{"name":"demo"}', env: { B_HERE: "1" } }), [
    "a",
    "a",
  ]);
});

test("useHostOf は登録に無い名前なら、ほかの実装に倒さずに投げる", () => {
  const got = selectInFakeRepo("useHostOf(project); return hostName();", { projectJson: '{"name":"demo","host":"zzz"}' }) as { error: string };
  assert.match(got.error, /^登録ファイル .*host\/hosts\.json に zzz がありません$/);
});

test("useHostOf は host が空でない文字列でなければ、project.json のパスと値を入れて投げる", () => {
  for (const value of ['""', "1", "null", '["b"]']) {
    const got = selectInFakeRepo("useHostOf(project); return hostName();", { projectJson: `{"name":"demo","host":${value}}` }) as { error: string };
    assert.match(got.error, new RegExp(`/project/project\\.json の host が空でない文字列ではありません: ${value.replace(/[[\]]/g, "\\$&")}$`));
  }
});

test("useHostOf は project.json が読めなければ投げる", () => {
  const got = selectInFakeRepo("useHostOf(project); return hostName();") as { error: string };
  assert.match(got.error, /ENOENT/);
});

test("useHost は名前の実装に置き換え、後から呼んだ useHost・useHostOf で置き換わる", () => {
  assert.deepEqual(
    selectInFakeRepo(
      `const seen = [hostName()];
      useHost("b");
      seen.push(hostName());
      useHost("a");
      seen.push(hostName());
      useHostOf(project);
      seen.push(hostName());
      return seen;`,
      { projectJson: '{"name":"demo","host":"b"}' },
    ),
    ["a", "b", "a", "b"],
  );
});

// 場所（open が記録した hostPlace）は、場所を環境から決められない呼び出し元（一覧のプラグインなど）のために project の記録から渡す
test("useHostOf は project.json の hostPlace を実装の usePlace に渡し、空文字列も渡す。欄が無ければ null（忘れる）だけを渡す", () => {
  const places = (projectJson: string) => selectInFakeRepo("useHostOf(project); return globalThis.places;", { projectJson });
  assert.deepEqual(places('{"name":"demo","host":"b","hostPlace":"2"}'), [
    ["b", null],
    ["b", "2"],
  ]);
  assert.deepEqual(places('{"name":"demo","host":"b","hostPlace":""}'), [
    ["b", null],
    ["b", ""],
  ]);
  assert.deepEqual(places('{"name":"demo","host":"b"}'), [["b", null]]);
});

test("useHostOf は hostPlace が文字列でなければ、project.json のパスと値を入れて投げ、実装を選ばない", () => {
  for (const value of ["1", "null", '["2"]']) {
    const got = selectInFakeRepo("useHostOf(project); return hostName();", { projectJson: `{"name":"demo","host":"b","hostPlace":${value}}` }) as {
      error: string;
    };
    assert.match(got.error, new RegExp(`/project/project\\.json の hostPlace が文字列ではありません: ${value.replace(/[[\]]/g, "\\$&")}$`));
  }
  assert.equal(selectInFakeRepo("try { useHostOf(project); } catch {} return globalThis.places ?? null;", { projectJson: '{"host":"b","hostPlace":1}' }), null);
});

// 読み込んだ実装は同じ module が使い回されるので、前の project の場所を次の useHost に持ち越させない
test("useHost は選んだ実装の場所を null に戻す", () => {
  assert.deepEqual(selectInFakeRepo('useHostOf(project); useHost("b"); useHost("a"); return globalThis.places;', { projectJson: '{"host":"b","hostPlace":"2"}' }), [
    ["b", null],
    ["b", "2"],
    ["b", null],
    ["a", null],
  ]);
});
