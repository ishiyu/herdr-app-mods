// いまある project のフォルダを探す。projects（一覧）と thread-count（起動本数）が同じ探し方をする。
// project は <repo>/.local/local-projects/<名前> か、古い名前の <repo>/.local/hc-projects/<名前> にある。repo はすべて ghq の下に
// ある前提で、ghq の root から探す（ghq の外の repo の project は、自分の project のほかは載らない）
import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync, statSync } from "node:fs";

// 新しい名前を先に見る
const PLACE_NAMES = ["local-projects", "hc-projects"];

// bash の glob と同じく、無い・フォルダでない・読めない所は黙って飛ばす
const UNREACHABLE = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"]);

function unreachable(e: unknown): boolean {
  return UNREACHABLE.has((e as NodeJS.ErrnoException).code ?? "");
}

// フォルダの中の名前。bash の * と同じく、. で始まる名前を拾わない
export function visibleNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.startsWith("."));
  } catch (e) {
    if (unreachable(e)) return [];
    throw e;
  }
}

// bash の [[ -f ]] と同じく、symlink の先がファイルでよい。調べられないもの（UNREACHABLE）は黙ってファイルでないとみなす
export function isReachableFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    if (unreachable(e)) return false;
    throw e;
  }
}

// bash の [[ -d ]] と同じく、symlink の先がフォルダでよい
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (e) {
    if (unreachable(e)) return false;
    throw e;
  }
}

// 文字列をコードポイント順に比べる。UTF-8 のバイトの順はコードポイントの順と同じ。JavaScript の < は UTF-16 の単位で比べ、
// U+FFFF より上の字で順が変わる
export function compareCodePoints(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

// ghq の root。前の bash の版の `while read … done < <(ghq root --all)` と同じく、ghq が無い・失敗するときも止めずに、出た行だけを使う。
// 失敗の理由は ghq が stderr に出す
export function ghqRoots(): string[] {
  const result = spawnSync("ghq", ["root", "--all"], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
  // 起動できないときは、bash の「command not found」の代わりに理由を出す
  if (result.error) console.error(`ghq: ${result.error.message}`);
  return (result.stdout ?? "").split("\n").filter((line) => line !== "");
}

// project のフォルダ（実パス）。先頭は ownDir（呼び出し側が実パスにして渡す）。並びは root の順 → 置き場の名前の順 → パス全体の
// コードポイント順。worktree の .local は元の checkout への symlink のことがあり、古い名前のフォルダは新しい名前のフォルダへの
// symlink のことがあるので、同じ実パスを 2 回入れない
export function findProjects(ownDir: string, roots: string[]): string[] {
  const dirs = [ownDir];
  const seen = new Set(dirs);
  for (const root of roots) {
    const repos: string[] = [];
    for (const host of visibleNames(root)) {
      for (const owner of visibleNames(`${root}/${host}`)) {
        for (const repo of visibleNames(`${root}/${host}/${owner}`)) repos.push(`${root}/${host}/${owner}/${repo}`);
      }
    }
    for (const place of PLACE_NAMES) {
      const configs: string[] = [];
      for (const repo of repos) {
        const placeDir = `${repo}/.local/${place}`;
        for (const name of visibleNames(placeDir)) {
          const config = `${placeDir}/${name}/project.json`;
          if (isReachableFile(config)) configs.push(config);
        }
      }
      configs.sort(compareCodePoints);
      for (const config of configs) {
        const dir = realpathSync(config.slice(0, -"/project.json".length));
        if (seen.has(dir)) continue;
        seen.add(dir);
        dirs.push(dir);
      }
    }
  }
  return dirs;
}
