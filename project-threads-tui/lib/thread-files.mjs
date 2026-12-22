// threads/<id>/ の thread.json・status.json・question.md・report-current（報告の印）を、変わったものだけ読んで覚えておく。
// node（Apple 以外の署名）はファイルの open をセキュリティ製品に待たされる（1 回 数十 ms）ので、周期的に全部を読み直さない。
// stat は待たされないので、変わったかどうかは stat の mtime・size・inode で見て、変わったファイルだけを開く。
// 読み直すきっかけは 3 つ: hc に thread の terminal が増えたこと（refresh）、threads/ の監視（fs.watch。macOS では FSEvents で、
// ファイルを開いて見張るわけではない）、取りこぼしに備えた周期的な stat の見比べ（sweep）

import * as fsPromises from "node:fs/promises";
import { currentReportOf } from "../../project-threads/state.js";

// 順に読む間に bin/report が書くと、新しい印と前の status.json の組になることがある。印は status.json を書き終えてから置かれるので、
// 印の変化の知らせで全部を見比べ直せば（handleWatch）そろう
export const FILES = { thread: "thread.json", status: "status.json", question: "question.md", current: "report-current" };
// 中身を JSON として読まないファイルの読み方
const PARSE = { question: (text) => text, current: currentReportOf };
const THREAD_ID = /^t\d+$/;

// fs.watch（recursive）が返す threads/ からの相対パスを、読み直す対象にする。
// { id, file: "thread" | "status" | "question" | "current" | "dir" } か、全部を見比べる { sweep: true }、関係なければ null。
// フォルダの出入り（bin/cleanup が .deleted/ へ移す）は元と先の両方のパスで届くので、どちらも「dir」にする
export function changeOf(relPath) {
  if (relPath === null || relPath === undefined || relPath === "") return { sweep: true };
  const p = String(relPath).replace(/\\/g, "/").replace(/\/+$/, "");
  let m = /^(?:\.deleted\/)?(t\d+)$/.exec(p);
  if (m) return { id: m[1], file: "dir" };
  m = /^(t\d+)\/(thread\.json|status\.json|question\.md|report-current)$/.exec(p);
  if (m) return { id: m[1], file: Object.keys(FILES).find((k) => FILES[k] === m[2]) };
  // 回答済みにすると question.md が questions/ へ移る
  m = /^(t\d+)\/questions(?:\/.*)?$/.exec(p);
  if (m) return { id: m[1], file: "question" };
  return null;
}

function stampOf(stat) {
  return stat === null ? null : `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
}

export class ThreadFiles {
  // fs は node:fs/promises と同じ形（stat・readFile・readdir）。テストで差し替える
  constructor(project, { fs = fsPromises, onChange = () => {} } = {}) {
    this.dir = `${project}/threads`;
    this.fs = fs;
    this.onChange = onChange;
    // id → { values, stamps, error }。values と stamps の鍵は FILES と同じ
    this.entries = new Map();
    // 同じ thread の読み直しを重ねない（id → 実行中の Promise）
    this.queue = new Map();
    // 開いた回数（初回の読み込みの時間を測るときに使う）
    this.opened = 0;
  }

  async stat(path) {
    try {
      return await this.fs.stat(path);
    } catch (e) {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
      throw e;
    }
  }

  async ids() {
    try {
      return (await this.fs.readdir(this.dir)).filter((name) => THREAD_ID.test(name));
    } catch (e) {
      // thread をまだ起動していない project には threads/ が無い
      if (e.code === "ENOENT") return [];
      throw e;
    }
  }

  // 1 つのファイルを、stat が前と違うときだけ開いて読む。変わったら true
  async readIfChanged(id, file, entry) {
    const path = `${this.dir}/${id}/${FILES[file]}`;
    const stat = await this.stat(path);
    const stamp = stampOf(stat);
    if (stamp === entry.stamps[file]) return false;
    if (stat === null) {
      entry.values[file] = null;
      entry.stamps[file] = null;
      return true;
    }
    let text;
    try {
      this.opened++;
      text = await this.fs.readFile(path, "utf8");
    } catch (e) {
      // stat と open の間に消えた（question.md が回答済みへ移された）
      if (e.code !== "ENOENT") throw e;
      entry.values[file] = null;
      entry.stamps[file] = null;
      return true;
    }
    if (PARSE[file]) {
      entry.values[file] = PARSE[file](text);
    } else {
      try {
        entry.values[file] = JSON.parse(text);
      } catch {
        // 書きかけを読んだ。stamp を覚えずに前の値を残し、次の見比べで読み直す
        entry.error = `${id}/${FILES[file]} を JSON として読めません`;
        return false;
      }
    }
    entry.stamps[file] = stamp;
    entry.error = null;
    return true;
  }

  // thread 1 つのファイルを見比べて、変わったものを読む。フォルダが無くなっていれば忘れる。
  // files を渡すとそのファイルだけを見る
  refresh(id, files = Object.keys(FILES)) {
    const run = async () => {
      const dirStat = await this.stat(`${this.dir}/${id}`);
      if (dirStat === null) {
        if (this.entries.delete(id)) this.onChange();
        return;
      }
      const none = () => Object.fromEntries(Object.keys(FILES).map((file) => [file, null]));
      const entry = this.entries.get(id) ?? { values: none(), stamps: none(), error: null };
      let changed = !this.entries.has(id);
      this.entries.set(id, entry);
      for (const file of files) {
        if (await this.readIfChanged(id, file, entry)) changed = true;
      }
      if (changed) this.onChange();
    };
    const prev = this.queue.get(id) ?? Promise.resolve();
    const next = prev.then(run, run);
    this.queue.set(id, next);
    next.finally(() => {
      if (this.queue.get(id) === next) this.queue.delete(id);
    }).catch(() => {});
    return next;
  }

  // 初回に全部の thread を読む。新しい id から読むので、一覧の上（新しい thread）から順に出る。
  // concurrency は同時に読む thread の数
  async loadAll({ concurrency = 4 } = {}) {
    const ids = (await this.ids()).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    let next = 0;
    const worker = async () => {
      while (next < ids.length) await this.refresh(ids[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  }

  // 取りこぼしに備えた見比べ。フォルダの出入りを readdir で、ファイルの変化を stat で見る（開くのは変わったものだけ）
  async sweep() {
    const ids = new Set(await this.ids());
    for (const id of [...this.entries.keys()]) {
      if (!ids.has(id)) {
        this.entries.delete(id);
        this.onChange();
      }
    }
    for (const id of ids) await this.refresh(id);
  }

  // fs.watch の 1 件
  async handleWatch(relPath) {
    const change = changeOf(relPath);
    if (change === null) return;
    if (change.sweep) return this.sweep();
    if (change.file === "dir") return this.refresh(change.id);
    // フォルダごと新しい thread なら全部読む。報告の印は status.json の at と合わせて使うので、印の変化でも全部を見比べる
    return this.refresh(change.id, this.entries.has(change.id) && change.file !== "current" ? [change.file] : undefined);
  }

  // 一覧の mod の read() と同じ形（thread.json の中身に report・question・current を足したもの）。thread.json がまだ無い thread は出さない
  threads() {
    const out = [];
    for (const [id, e] of this.entries) {
      if (e.values.thread === null) continue;
      out.push({ id, ...e.values.thread, report: e.values.status, question: e.values.question, current: e.values.current });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }

  errors() {
    return [...this.entries.values()].map((e) => e.error).filter(Boolean);
  }
}
