// pj ls が project.json の umbrella を読む部品（src/bin/project-file.ts）
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fsPromises from "node:fs/promises";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectFile } from "../src/bin/project-file.ts";

async function project(config: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "project-file-"));
  await writeFile(join(dir, "project.json"), JSON.stringify(config));
  return dir;
}

// mtime の粒度より速く書き直しても違いが出るよう、時刻を進める
async function touch(path: string, seconds: number): Promise<void> {
  const at = new Date(Date.now() + seconds * 1000);
  await utimes(path, at, at);
}

// Bun の fs.watch が知らせを捨てた状況を作る: rewrites に載せたファイルを 1 回目に読んだ直後に書き直し、その知らせ（handleWatch）は渡さない。
// stat と readFile の回数をファイルごとに数える
function droppingFs(rewrites: Map<string, string>) {
  const stats = new Map<string, number>();
  const reads = new Map<string, number>();
  return {
    stats,
    reads,
    stat: (path: string) => {
      stats.set(path, (stats.get(path) ?? 0) + 1);
      return fsPromises.stat(path);
    },
    readFile: async (path: string, encoding: "utf8") => {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      const text = await fsPromises.readFile(path, encoding);
      const next = rewrites.get(path);
      if (next !== undefined) {
        rewrites.delete(path);
        await writeFile(path, next);
        await touch(path, 10);
      }
      return text;
    },
  };
}

test("知らせの後に書き直されて次の知らせが来なくても、RECHECK_MS 後の見比べで読み直す（空の project.json）", async () => {
  const dir = await project({ umbrella: "#1", umbrellaTitle: "前" });
  try {
    const rewrites = new Map<string, string>();
    // onChange を呼んだ時点の umbrella。2 回目の見比べの後にも呼ぶことを確かめる
    const seen: string[] = [];
    const file = new ProjectFile(dir, { fs: droppingFs(rewrites), onChange: () => seen.push(file.umbrella), recheckMs: 1 });
    await file.refresh();
    assert.equal(file.umbrella, "#1 前");
    const path = join(dir, "project.json");
    await writeFile(path, "");
    await touch(path, 5);
    rewrites.set(path, JSON.stringify({ umbrella: "#2", umbrellaTitle: "後" }));
    await file.handleWatch();
    assert.equal(rewrites.size, 0, "1 回目の読みで書き直した");
    assert.equal(file.umbrella, "#2 後");
    assert.equal(file.error, null);
    assert.equal(seen.at(-1), "#2 後");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("知らせの後に書き直されて次の知らせが来なくても、RECHECK_MS 後の見比べで読み直す（中身のある書き直し）", async () => {
  const dir = await project({ umbrella: "#1" });
  try {
    const rewrites = new Map<string, string>();
    const file = new ProjectFile(dir, { fs: droppingFs(rewrites), recheckMs: 1 });
    await file.refresh();
    const path = join(dir, "project.json");
    await writeFile(path, JSON.stringify({ umbrella: "#2" }));
    await touch(path, 5);
    rewrites.set(path, JSON.stringify({ umbrella: "#3" }));
    await file.handleWatch();
    assert.equal(rewrites.size, 0, "1 回目の読みで書き直した");
    assert.equal(file.umbrella, "#3");
    assert.equal(file.error, null);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("RECHECK_MS 後の見比べは stat だけで、変わっていなければ開かない", async () => {
  const dir = await project({ umbrella: "#1" });
  try {
    const fs = droppingFs(new Map());
    let changes = 0;
    const file = new ProjectFile(dir, { fs, onChange: () => changes++, recheckMs: 1 });
    await file.refresh();
    assert.equal(changes, 0, "refresh は onChange を呼ばない");
    const path = join(dir, "project.json");
    const stats = fs.stats.get(path)!;
    const reads = fs.reads.get(path)!;
    await writeFile(path, JSON.stringify({ umbrella: "#2" }));
    await touch(path, 5);
    await file.handleWatch();
    assert.equal(fs.stats.get(path), stats + 2, "知らせ 1 つにつき 2 回見比べる");
    assert.equal(fs.reads.get(path), reads + 1, "2 回目は変わっていないので開かない");
    assert.equal(changes, 2, "読んだ値が変わったかに依らず 2 回とも知らせる");
    assert.equal(file.umbrella, "#2");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("project.json が無い・壊れた JSON のときは理由を持ち、直した後の refresh で消える", async () => {
  const dir = await mkdtemp(join(tmpdir(), "project-file-"));
  try {
    const path = join(dir, "project.json");
    const file = new ProjectFile(dir);
    await file.refresh();
    const missing = file.error;
    assert.match(missing ?? "", /^project\.json を読めません: /, "無い");
    await writeFile(path, "{\"umbrella\":");
    await file.refresh();
    assert.match(file.error ?? "", /^project\.json を読めません: /, "壊れた JSON");
    assert.notEqual(file.error, missing, "壊れた JSON の理由に置き換わる");
    await writeFile(path, JSON.stringify({ umbrella: "#1" }));
    await file.refresh();
    assert.equal(file.error, null);
    assert.equal(file.umbrella, "#1");
  } finally {
    await rm(dir, { recursive: true });
  }
});
