// project memory の索引（memory/MEMORY.md）を整える。外す memory は消さずに memory/archive/ へ移して索引から行を外し、
// 長すぎる要約は索引の行を書き換える。archive/ には索引を置かない（後で要るときは、ファイル名と frontmatter の description で探す）。
// coordinator が候補の中身を会話に読み込まずに済むよう、洗い出した候補のファイル（<project>/memory-cleanup.md）の番号でも行える。
// coordinator は Bash でファイルを書き換えない決まりに従うので、索引の行を消すには行の全文を Edit に渡すことになり、
// 数十件で会話が大きくなる（v7-search の 49 件で Edit 27 回）。
// どの形も全件を先に検査し、1 件でも通らなければ何も変えない。
// 入口は拡張子の無い memory（open が書く許可の規則 Bash(<bin>/memory *) がパスを名前で指すため）で、import されたら動く。
//
// usage: memory <project のフォルダ> archive <名前>...
//        memory <project のフォルダ> summary <名前> <新しい要約> [<名前> <新しい要約>...]
//        memory <project のフォルダ> apply (all | <番号> | <番号>-<番号>)... [--except <番号>...]
//        memory <project のフォルダ> apply none   （user が全部を断った。候補のファイルを消すだけ）
//        memory <project のフォルダ> check   （候補のファイルを検査し、件数を出す）
//        memory <project のフォルダ> long    （要約が上限を超える索引の行を出す）
// <名前> は memory のファイル名から .md を除いたもの（索引の行のリンク）。
//
// 候補のファイルの形（洗い出す側が書く。番号は通しで、見出しで種類が決まる。番号の行の下の字下げした行は説明として読まない）:
//   ## 外す
//   1. `<名前>` — <外す理由>
//   ## 要約を直す
//   2. `<名前>` — <新しい要約>
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  countChars,
  indexEntry,
  MEMORY_CANDIDATES_FILE,
  MEMORY_TIDIED_FILE,
  memoryIndexEntries,
  splitLines,
  SUMMARY_MAX_CHARS,
  summaryOf,
} from "../lib/memory-index.ts";

type Kind = "archive" | "summary";
// label は失敗の出力で件を示す呼び名
type Op = { kind: Kind; name: string; text: string; label: string };
type Candidate = { no: number; kind: Kind; name: string; text: string };
type Paths = { project: string; memory: string; index: string; candidates: string };

const CANDIDATE_ITEM = /^(?<n>[0-9]+)\. `(?<name>[^`]+)` — (?<text>.*)$/s;
const LEADING_SPACE = /^\p{White_Space}+/u;
const TRAILING_SPACE = /\p{White_Space}+$/u;

function usage(): never {
  // 前の bash の版の $0 と同じく、呼ばれた入口のパスを出す
  console.error(
    `usage: ${process.argv[1]} <project のフォルダ> (archive <名前>... | summary <名前> <新しい要約>... | apply (all | <番号> | <番号>-<番号>)... [--except <番号>...] | apply none | check | long)`,
  );
  process.exit(1);
}

function reject(message: string): never {
  console.error(message);
  process.exit(1);
}

// 前の bash の版の [[ -f ]] と同じく、無い・途中がフォルダでないものはファイルでないとみなす
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

// 要約は前後の空白を除いて使う
function trimmed(text: string): string {
  return text.replace(LEADING_SPACE, "").replace(TRAILING_SPACE, "");
}

// jq の group_by と同じ順（UTF-8 のバイト順 = コードポイントの順）で名前を比べる。string の < は UTF-16 の単位で比べる
function compareCodePoints(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

function addOp(ops: Op[], problems: string[], kind: Kind, given: string, text: string, label: string): void {
  const name = given.endsWith(".md") ? given.slice(0, -3) : given;
  // 索引のリンクと archive/ のファイル名にそのまま使うので、パスの区切りを含むものは受けない
  if (name === "" || name.includes("/") || name.startsWith(".")) {
    problems.push(`${label}: 名前として読めません（<名前> は索引の行のリンクから .md を除いたもの）`);
    return;
  }
  ops.push({ kind, name, text, label });
}

// 操作を検査し、通らない件を problems に足す。並びは前の bash の版と同じ（ファイル → 名前の重なり → 索引の行の数 → 要約）
function validate(paths: Paths, ops: Op[], problems: string[]): void {
  for (const op of ops) {
    if (op.kind !== "archive") continue;
    if (!isFile(`${paths.memory}/${op.name}.md`)) {
      problems.push(`${op.label}: memory/${op.name}.md がありません`);
    } else if (existsSync(`${paths.memory}/archive/${op.name}.md`)) {
      problems.push(`${op.label}: memory/archive/${op.name}.md が既にあります（前に外した同じ名前の memory）`);
    }
  }
  const links = splitLines(readFileSync(paths.index, "utf8")).flatMap((line) => indexEntry(line)?.link ?? []);
  // sort は安定なので、同じ名前の中では渡した順が残る。2 件目からを重なりとする
  const byName = [...ops].sort((a, b) => compareCodePoints(a.name, b.name));
  for (let i = 1; i < byName.length; i++) {
    if (byName[i].name === byName[i - 1].name) problems.push(`${byName[i].label}: 同じ名前が前の件と重なっています`);
  }
  for (const op of ops) {
    const count = links.filter((link) => link === `${op.name}.md`).length;
    if (count === 0) {
      problems.push(`${op.label}: 索引に \`${op.name}.md\` の行がありません（<名前> は索引の行のリンクから .md を除いたもの）`);
    } else if (count > 1) {
      problems.push(`${op.label}: 索引に \`${op.name}.md\` の行が ${count} 行あります`);
    }
  }
  for (const op of ops) {
    if (op.kind !== "summary") continue;
    const text = trimmed(op.text);
    if (text === "") problems.push(`${op.label}: 新しい要約が空です`);
    else if (text.includes("\n")) problems.push(`${op.label}: 新しい要約に改行があります`);
    else if (text.startsWith("—")) problems.push(`${op.label}: 新しい要約の先頭に — があります（— は付けずに渡す）`);
    else if (countChars(text) > SUMMARY_MAX_CHARS) {
      problems.push(`${op.label}: 新しい要約が ${countChars(text)} 文字で、${SUMMARY_MAX_CHARS} 文字を超えます`);
    }
  }
}

// 検査で通らない件があれば、何も変えずに理由と <対応> を出して終わる
function stopIfProblems(problems: string[], action: string): void {
  if (problems.length === 0) return;
  console.error(`次の ${problems.length} 件が通らないので、何も変えていません:`);
  for (const problem of problems) console.error(`- ${problem}`);
  reject(action);
}

// 操作を行う。索引を書き換えてからファイルを archive/ へ移す（途中で失敗しても memory のファイルは失われない）
function execute(paths: Paths, ops: Op[]): void {
  const drop = new Set(ops.filter((op) => op.kind === "archive").map((op) => `${op.name}.md`));
  const rewrite = new Map(ops.filter((op) => op.kind === "summary").map((op) => [`${op.name}.md`, trimmed(op.text)]));
  const lines = splitLines(readFileSync(paths.index, "utf8")).flatMap((line) => {
    const entry = indexEntry(line);
    if (entry === null) return [line];
    if (drop.has(entry.link)) return [];
    const text = rewrite.get(entry.link);
    return text === undefined ? [line] : [`${entry.prefix} — ${text}`];
  });
  // 前の版の printf '%s\n' "$(…)" と同じく、末尾の改行をすべて落としてから 1 つ付ける
  writeFileSync(paths.index, `${lines.map((line) => `${line}\n`).join("").replace(/\n+$/, "")}\n`);
  for (const op of ops) {
    if (op.kind !== "archive") continue;
    mkdirSync(`${paths.memory}/archive`, { recursive: true });
    renameSync(`${paths.memory}/${op.name}.md`, `${paths.memory}/archive/${op.name}.md`);
  }
}

// 整理を終えた時点の索引の行数を残す。handoff はここから増えた行数で、次に整理の thread を起動するかを決める
function markTidied(paths: Paths): void {
  writeFileSync(`${paths.project}/${MEMORY_TIDIED_FILE}`, `${memoryIndexEntries(paths.index)}\n`);
}

function countOps(ops: Op[], kind: Kind): number {
  return ops.filter((op) => op.kind === kind).length;
}

function rejectWithoutCandidates(paths: Paths): never {
  reject(
    `候補のファイル ${paths.candidates} がありません（整理は済んだか、まだ洗い出していない）。このことを user に 1 行で伝えてください`,
  );
}

// 候補のファイルを読む。読めない行は problems に足す
function readCandidates(paths: Paths, problems: string[]): Candidate[] {
  if (!isFile(paths.candidates)) rejectWithoutCandidates(paths);
  const candidates: Candidate[] = [];
  const seen = new Set<number>();
  let kind: Kind | null = null;
  splitLines(readFileSync(paths.candidates, "utf8")).forEach((line, i) => {
    const lineNo = i + 1;
    if (line.startsWith("## ")) {
      kind = line.startsWith("## 外す") ? "archive" : line.startsWith("## 要約を直す") ? "summary" : null;
    }
    if (!/^[0-9]+\./.test(line)) return;
    const groups = CANDIDATE_ITEM.exec(line)?.groups;
    if (groups === undefined) {
      problems.push(`候補のファイルの ${lineNo} 行目が「<番号>. \`<名前>\` — <理由か新しい要約>」の形になっていません`);
      return;
    }
    const no = Number(groups.n);
    if (kind === null) {
      problems.push(`候補のファイルの ${lineNo} 行目（${no} 番）が「## 外す」「## 要約を直す」の見出しの下にありません`);
    } else if (groups.text.includes("\t")) {
      problems.push(`候補のファイルの ${lineNo} 行目（${no} 番）にタブがあります`);
    } else if (seen.has(no)) {
      problems.push(`候補のファイルに ${no} 番が 2 つあります`);
    } else {
      seen.add(no);
      candidates.push({ no, kind, name: groups.name, text: groups.text });
    }
  });
  if (candidates.length === 0 && problems.length === 0) problems.push("候補のファイルに番号の行が 1 つもありません");
  return candidates;
}

// 番号の並び（小さい順）を「1〜3・5」の形で書く
function rangesOf(numbers: number[]): string {
  const runs: string[] = [];
  let from = numbers[0];
  for (let i = 1; i <= numbers.length; i++) {
    if (i < numbers.length && numbers[i] === numbers[i - 1] + 1) continue;
    const to = numbers[i - 1];
    runs.push(from === to ? `${from}` : `${from}〜${to}`);
    from = numbers[i];
  }
  return runs.join("・");
}

// 候補の件数と番号の範囲を「95 件（外す 49 件: 1〜49、要約を直す 46 件: 50〜95）」の形で書く
function describeCandidates(candidates: Candidate[]): string {
  const parts: string[] = [];
  for (const [kind, label] of [["archive", "外す"], ["summary", "要約を直す"]] as const) {
    const numbers = candidates.filter((c) => c.kind === kind).map((c) => c.no).sort((a, b) => a - b);
    if (numbers.length > 0) parts.push(`${label} ${numbers.length} 件: ${rangesOf(numbers)}`);
  }
  return `${candidates.length} 件（${parts.join("、")}）`;
}

// apply に渡した番号（all・<番号>・<番号>-<番号>、--except の後ろは除く番号）から、行う番号を決める
function selectNumbers(specs: string[], candidates: Candidate[]): Set<number> {
  const all = candidates.map((c) => c.no);
  let selected = new Set<number>();
  let except = false;
  for (const spec of specs) {
    if (spec === "--except") {
      except = true;
      continue;
    }
    if (spec === "all" && !except) {
      selected = new Set(all);
      continue;
    }
    const m = /^([0-9]+)(-([0-9]+))?$/.exec(spec);
    if (m === null) {
      reject(`番号として読めません: ${spec}（all・<番号>・<番号>-<番号> で渡し、除く番号は --except の後ろに並べる）`);
    }
    // 0 で始まる番号も 10 進で読む
    const from = parseInt(m[1], 10);
    const to = parseInt(m[3] ?? m[1], 10);
    for (const n of [from, to]) {
      if (!all.includes(n)) {
        reject(`${n} 番は候補のファイルにありません（候補は ${describeCandidates(candidates)}）。user の答えの番号を確かめてください`);
      }
    }
    for (let n = from; n <= to; n++) {
      if (!all.includes(n)) continue;
      if (except) selected.delete(n);
      else selected.add(n);
    }
  }
  return selected;
}

function main(args: string[]): void {
  if (args.length < 2 || !isFile(`${args[0]}/project.json`)) usage();
  const project = resolve(args[0]);
  const action = args[1];
  const rest = args.slice(2);
  const paths: Paths = {
    project,
    memory: `${project}/memory`,
    index: `${project}/memory/MEMORY.md`,
    candidates: `${project}/${MEMORY_CANDIDATES_FILE}`,
  };
  if (!isFile(paths.index)) reject(`${paths.index} がありません`);

  const ops: Op[] = [];
  const problems: string[] = [];
  switch (action) {
    case "archive": {
      if (rest.length < 1) usage();
      for (const name of rest) addOp(ops, problems, "archive", name, "", `\`${name}\``);
      validate(paths, ops, problems);
      stopIfProblems(
        problems,
        "名前を直して呼び直してください。直せない件（ファイルが無い・archive に同じ名前がある）は、除いて呼び直し、除いた件と理由を user に伝えて判断を仰いでください",
      );
      execute(paths, ops);
      console.log(`${countOps(ops, "archive")} 件を memory/archive/ へ移し、索引から行を外しました`);
      return;
    }
    case "summary": {
      if (rest.length < 2 || rest.length % 2 !== 0) usage();
      for (let i = 0; i < rest.length; i += 2) addOp(ops, problems, "summary", rest[i], rest[i + 1], `\`${rest[i]}\``);
      validate(paths, ops, problems);
      stopIfProblems(
        problems,
        `名前か要約を直して呼び直してください（要約は ${SUMMARY_MAX_CHARS} 文字まで。何についての決定・事実・手順かを残し、日時・thread の id・進行の状態は本文に回す）`,
      );
      execute(paths, ops);
      console.log(`${countOps(ops, "summary")} 件の索引の行の要約を書き換えました`);
      return;
    }
    case "apply": {
      if (rest.length < 1) usage();
      if (rest[0] === "none") {
        if (rest.length !== 1) usage();
        if (!isFile(paths.candidates)) rejectWithoutCandidates(paths);
        unlinkSync(paths.candidates);
        markTidied(paths);
        console.log("候補をどれも行わず、候補のファイルを消しました");
        return;
      }
      const candidates = readCandidates(paths, problems);
      stopIfProblems(
        problems,
        "候補のファイルが読めないので、何も行っていません。候補を書いた thread に直させるか、user に伝えてください",
      );
      const selected = selectNumbers(rest, candidates);
      if (selected.size === 0) {
        reject(
          "行う番号が 1 つも残らないので、何も行っていません（全部から除くなら all --except <番号>、user が全部を断ったなら none）",
        );
      }
      for (const c of candidates) {
        if (selected.has(c.no)) addOp(ops, problems, c.kind, c.name, c.text, `${c.no} 番 \`${c.name}\``);
      }
      validate(paths, ops, problems);
      stopIfProblems(problems, "通らない番号を --except で除いて呼び直し、除いた件と理由を user に 1 行で伝えてください");
      execute(paths, ops);
      // 行わなかった番号は user が断った件として、候補ごと消す（残すと、次の洗い出しまで未回答の候補に見える）
      unlinkSync(paths.candidates);
      markTidied(paths);
      console.log(
        `候補の ${ops.length} 件を行い（外す ${countOps(ops, "archive")} 件・要約を直す ${countOps(ops, "summary")} 件）、候補のファイルを消しました`,
      );
      return;
    }
    case "check": {
      if (rest.length !== 0) usage();
      const candidates = readCandidates(paths, problems);
      stopIfProblems(problems, "候補のファイルを直してから、もう一度 check を呼んでください");
      for (const c of candidates) addOp(ops, problems, c.kind, c.name, c.text, `${c.no} 番 \`${c.name}\``);
      validate(paths, ops, problems);
      stopIfProblems(problems, "候補のファイルの該当の番号を直すか外してから、もう一度 check を呼んでください");
      // 洗い出した thread がこの 1 行を報告の要約に写す。apply を知らない（開き直す前の）coordinator も受けられるよう、対応を添える。
      // 入口のパスは describe と同じく process.argv[1] から作る
      const modDir = resolve(dirname(process.argv[1]), "..");
      console.log(
        `memory の整理候補は ${describeCandidates(candidates)}です。一覧: ${paths.candidates}。中身は読まずに件数を user に示し、承認された番号を \`${modDir}/bin/memory ${project} apply\` に渡してください（全部は all、除くなら all --except <番号...>、範囲は <番号>-<番号>、全部断られたら none）`,
      );
      return;
    }
    case "long": {
      if (rest.length !== 0) usage();
      const long = splitLines(readFileSync(paths.index, "utf8")).flatMap((line) => {
        const entry = indexEntry(line);
        if (entry === null) return [];
        const chars = countChars(summaryOf(entry.rest));
        return chars > SUMMARY_MAX_CHARS ? [{ name: entry.link.replace(/\.md$/, ""), chars }] : [];
      });
      if (long.length === 0) {
        console.log(`memory の索引に、要約が ${SUMMARY_MAX_CHARS} 文字を超える行はありません`);
        return;
      }
      console.log(`memory の索引に、要約が ${SUMMARY_MAX_CHARS} 文字を超える行が ${long.length} 件あります:`);
      for (const { name, chars } of long) console.log(`- ${name}（${chars} 文字）`);
      return;
    }
    default:
      usage();
  }
}

try {
  main(process.argv.slice(2));
} catch (e) {
  console.error(`memory: ${(e as Error).message}`);
  process.exit(1);
}
