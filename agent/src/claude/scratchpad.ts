// thread の claude の会話の一時フォルダ（scratchpad と、裏で動かしたコマンドの出力の tasks/）の置き場。cleanup が thread と一緒に消す
import { lstatSync } from "node:fs";
import { isDirectory } from "../../../core/src/lib/agent-api.ts";

// bash の [[ -L ]]
function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

// Claude Code は <CLAUDE_CODE_TMPDIR か /tmp>/claude-<uid>/<作業フォルダの絶対パスの英数字以外を - にした名前>/<会話の id>/ に作り、
// セッションが終わっても消さない（消えるのは macOS の tmp_cleaner の 3 日・Claude Code の保持期間の掃除・再起動だけ）。
// --resume で再開しても会話の id は変わらないので、thread 1 本につき 1 つ。起動のたびに別の id の空のフォルダもできるが、それは消さない。
// 作業フォルダ（<paths> を順に見る）の名前の下の、会話の id（<session>）のフォルダを返す。名前を確かめられない・symlink を
// たどる恐れがあれば、その理由（note）を返す。無ければ null
export function scratchpadOf(paths: string[], session: string): { path: string } | { note: string } | null {
  const base = process.env.CLAUDE_CODE_TMPDIR || "/tmp";
  if (!base.startsWith("/")) return { note: `CLAUDE_CODE_TMPDIR（${base}）が絶対パスでない` };
  const root = `${base.replace(/\/$/, "")}/claude-${process.getuid?.()}`;
  for (const path of paths) {
    // Claude Code は 200 文字を超える名前を先頭 200 文字と - とハッシュにし、英数字以外を UTF-16 の単位で - にする。どちらも実物で確かめていない
    if (Buffer.byteLength(path) > 200 || /[^\x20-\x7e]/.test(path)) {
      return { note: "thread のフォルダのパスが 200 文字を超えるか ASCII 以外の文字を含み、名前を確かめられない" };
    }
    const folder = `${root}/${path.replace(/[^a-zA-Z0-9]/g, "-")}`;
    for (const link of [folder, `${folder}/${session}`]) {
      if (isSymlink(link)) return { note: `${link} がシンボリックリンク` };
    }
    if (isDirectory(`${folder}/${session}`)) return { path: `${folder}/${session}` };
  }
  return null;
}

// 送り先に写さずに指すと読めなくなる、Claude の一時フォルダ（<一時フォルダ>/claude-<uid>/<作業フォルダの名前>/。片付けで消える）を
// 指す行か。relay が送る本文の行を見る
export function pointsToClaudeScratch(line: string, uid: number): boolean {
  return line.includes(`/claude-${uid}/-`);
}
