// 終わった thread を、その worktree・ローカルブランチと一緒にまとめて片付ける。coordinator が呼ぶ。
// id を付けずに呼ぶと、消せる thread と残す thread の一覧を出すだけで、何も消さない。
// id を付けて呼ぶと、直前の一覧の「消せる」に載った id だけを、消す直前に判定し直してから消す。
// 一覧と結果は短く出す。coordinator は片付けのたびに一覧を出し、その出力がそのまま coordinator の会話の context に積もるため。
// 消せる thread は題名と、どの thread にも決まって行うこと（terminal と一時フォルダを消す、など）のほかだけを添え、
// 残す thread は理由の種類ごとに id を並べる。--verbose を付けると、消すものの全部と、残す thread の題名と理由の全文を出す。
//
// 消せるのは、次をすべて満たす thread:
//   - 最後の報告が done で、その後に追加の依頼を受けていない（報告の印（report-current）の時刻が status.json と合う）。
//     terminal が無い・止まっている thread では、入力の hook が input-id を残しているときだけ見る（無ければ印が入力で消えない版）
//   - terminal が作業中・許可待ち・エラーでない。claude がターンを終えていて、バックグラウンドのコマンドか subagent が
//     動いているだけ（hc には working と出る）なら作業中とみなさず、terminal と一緒に止める
//   - worktrees.txt に記録した worktree がどれも、未コミットの変更（追跡していないファイルを含む）が無く、
//     ブランチが取り込み済みか、未マージでも push 済みで open の PR が無い。取り込み済みは、先頭のコミットが default branch の
//     祖先か、先頭のコミットを含む PR がマージ済み（コミットの associatedPullRequests を見る。squash merge も拾う）。
//     push 済みで open の PR が無いは、先頭のコミットが手元のどれかのリモートのブランチに含まれ、GitHub にもあり
//     （associatedPullRequests と同じ問い合わせの object が null でない）、先頭のコミットを含む open の PR・merge queue 中の
//     PR が無いこと。マージしない前提のブランチ（試し・閉じた PR・やめた作業）を消しても、リモートのブランチから戻せる
//     push していないコミット（先頭のコミットから辿れて、手元のどのリモートのブランチにも含まれないコミット）があるブランチは、
//     消すとそれを失うので、どの呼び方でも「未マージ」で残す。そのうち残す理由がそれだけの thread は、一覧の別の欄
//     「捨てると失うコミットがある thread」にブランチ・失うコミットの数と件名を添えて出し、--discard-unmerged でだけ消す
//   - 未回答の質問（question.md）が無い。片付けると一覧から消え、user が読めなくなる
//   - thread.json の terminal が、この thread のフォルダで起動したもの（もう無い terminal は見ない）
// ask で作った質問だけの行（thread.json の kind が question）は、質問が回答済みなら消せる（--merged では消さない）。
// 消すのは、記録した worktree とそのローカルブランチ、thread の terminal、thread の claude の一時フォルダ（scratchpad など）。
// thread のフォルダは threads/.deleted/ へ移す。リモートのブランチは消さない。worktrees.txt が無い thread は、thread だけを片付ける。
// message が新しい thread に引き継いだ thread（thread.json の supersededBy）は、引き継ぎ先が残っている間は残し、引き継ぎ先を
// 消すときに一緒に消す（引き継ぎ先の brief がこのフォルダを指す。worktree は引き継ぎ先に移してある）。引き継ぎ先がもう無ければ、
// 報告（superseded）を待たずに、ほかの thread と同じく判定する。
// 一時フォルダは、場所が確かなときだけ消す。確かでないときは理由を出して、残りの片付けを続ける。
// 移した後に、報告の写し（reports/<時刻>-<status>.md）を減らす。中身が後の写しか report.md にそのまま含まれる写しを消し、
// それでも 2 つ以上残れば、haiku に summary.md を書かせてから、最後の写しのほかを消す。要約に失敗したら写しは残す。
// thread を消した後に、回送の写し（relay が添付を写した relays/<回送 id>/）のうち、届いてから 7 日を過ぎ、片付けていない
// thread の brief.md のどれにも書かれていないものを消す。一覧には、消せる thread を消した後に当てはまる写しを出す。
//
// --merged を付けると、マージ後の片付けをする。user が PR のマージを伝えたときに coordinator が呼ぶ。消せるかの判定は
// 上と同じで、違うのは次の 3 つだけ:
//   - 一覧を出さずに、消せる thread をその場で消す（user の承認を省く。user が決めた）
//   - 取り込み済みを確かめた worktree が 1 つも無い thread（worktrees.txt が無い・記録した worktree がもう無い・未マージで
//     push 済みの worktree だけ）は消さない。未マージで push 済みの worktree は、ほかに取り込み済みの worktree があれば一緒に消す
//   - 残す理由が「merge queue 中の PR」だけの thread は、その PR を thread の prs.json に「マージされたら片付ける」印
//     （cleanupOnMerge）つきで書く。見張り（bin/pr-watch）がマージを確かめたら --pr-merged で消し、結果を coordinator に送る
//
// --pr-merged <id> は、--merged で merge queue 中だった PR のマージを確かめた見張りが呼ぶ。渡した thread だけを --merged と同じ
// 判定で消す（--merged は全 thread が対象で、coordinator がローカルで取り込み、user がまだ確かめていない thread まで消すため）。
// 結果の 1 行を出し、終了コードでも返す: 0 消した / 3 残した（理由がマージの反映の遅れでありうるものだけ。見張りが試し直す）/
// 1 残した・失敗 / 75 ほかの片付けが動いている。pr-watch が値で分けるので、予期しない失敗も 3・75 にしない
//
// 消す呼び出し（id つき・--merged・--handoff・--pr-merged・--discard-unmerged・--deleted <id>）は project に 1 本ずつにする
// （takeLock）。見張りが自動で消すので、引き継ぎの片付けや user の --merged と同じ thread を同時に消し合わないため。
// --pr-merged は待たずに 75 で終わり、ほかは待つ
//
// --handoff を付けると、coordinator の会話の引き継ぎのときの片付けをする。handoff の補助が呼ぶ。消せる thread を一覧を出さずに
// その場で消す（user が引き継ぎを頼んだことを承認とみなす。user が決めた）。判定は一覧と同じで、ほかに次の thread を残す:
//   - progress（memory/progress.md）の「動いている thread」の節に id がある。coordinator が、done でも user の確認や続きの依頼を
//     待つ thread をそこに書く
//   - progress より後に status.json を書いた（引き継ぎの間に報告した）。/clear の後の会話は、その報告を status.json で拾う
// 結果は /clear の後の最初の入力に添えるので、消した thread は id だけを出す。
//
// --discard-unmerged <id>... は、直前の一覧の「捨てると失うコミットがある thread」に載った id だけを、worktree とブランチごと消す。
// push していないコミットを失うので、coordinator は一覧を user に見せて承認を得てから呼ぶ。消せる thread を消す id つきの呼び出し
// とは引数で分け、互いの欄の id は断る（承認の取り違えを防ぐ）。消す直前に判定し直し、残す理由が push していないコミットの
// ほかにもできた thread と、worktree の先頭のコミットが一覧のときと違う thread は消さない（user が見たものと違うものを捨てない）。
// 結果の行に、捨てたブランチと先頭のコミットの SHA を出す（gc までは git branch <ブランチ> <SHA> で戻せる）
//
// --deleted を付けると、片付け済みの thread（threads/.deleted/）の報告の写しを、片付けのときと同じように減らす。
// 写しを減らす処理ができる前に片付けた thread のため。id を付けなければ一覧を出すだけで、一覧に載った id を付けると
// 判定し直してから減らす。summary.md がある thread・写しが 1 つ以下の thread には何もしないので、何度呼んでも結果は変わらない。
//
// 出力の文・終了コード・書くファイル・消す物は、coordinator・handoff・pr-watch が読むので変えない。
// 入口は拡張子の無い cleanup（coordinator と thread の許可の規則・handoff・pr-watch がパスで呼ぶ）で、import されたら動く。
//
// usage: cleanup <project のフォルダ> [<thread の id>...]
//        cleanup <project のフォルダ> --verbose
//        cleanup <project のフォルダ> --merged
//        cleanup <project のフォルダ> --discard-unmerged <thread の id>...
//        cleanup <project のフォルダ> --deleted [<thread の id>...]
//        cleanup <project のフォルダ> --pr-merged <thread の id>   （見張りの bin/pr-watch が呼ぶ）
//        cleanup <project のフォルダ> --handoff   （handoff の補助が呼ぶ）
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CHILD_MAX_BUFFER, spawnFailure } from "../lib/child-process.ts";
import { useClaudeConfigOf } from "../lib/claude-config.ts";
import { usage } from "../lib/cli.ts";
import { compareCodePoints, isDirectory, visibleNames } from "../lib/find-projects.ts";
import { hostGet, hostKillCaptured, hostRemoveCaptured } from "../lib/host.ts";
import { jqField, jqRaw, jqRawOrEmpty } from "../lib/jq.ts";
import { writeJsonFile } from "../lib/json-file.ts";
import { isFileOrThrow, readProjectConfig } from "../lib/project-config.ts";
import { currentReportOf, firstLineOf, INPUT_ID_FILE } from "../lib/report-mark.ts";
import { isBlank } from "../lib/text.ts";
import { turnEnded } from "../lib/transcript.ts";

const USAGE = [
  "<project のフォルダ> [<thread の id>...]",
  "<project のフォルダ> --verbose",
  "<project のフォルダ> --merged",
  "<project のフォルダ> --discard-unmerged <thread の id>...",
  "<project のフォルダ> --deleted [<thread の id>...]",
];

// 要約は 1 本あたり数十秒かかるので、複数の thread の分を同時に回す。claude を起動しすぎないよう、この数ずつにする
const SUMMARY_JOBS = 4;
// 要約 1 本の打ち切り（秒）。haiku で 10〜30 秒の見込み。ここで止まると片付け全体が待つので、next-actions より短くする
const SUMMARY_TIMEOUT = 120;
// 要約 1 本の費用の上限（ドル）。数十 KB の写しなら $0.01〜0.05 の見込みで、大きすぎる写しを渡したときの歯止め
const SUMMARY_BUDGET = "0.3";
const SUMMARY_MODEL = "haiku";
const SUMMARY_PROMPT = `あなたは local projects の bin/cleanup から非対話で呼ばれ、片付ける thread の要約を Markdown で書きます。ツールは使えません。
入力は、thread への依頼（brief.md）と、thread が作業の区切りごとに残した報告の写し（古い順）です。thread は報告のたびに前の内容を書き直すことがあり、この要約を書いた後に、最後の写しのほかは消えます。途中の写しにしか無い調査の結果・選択肢・決定を残すことが目的です。

次の 4 つの節だけを、この順に、見出しを変えずに書きます。
## 頼まれたこと
## 決めたこと
## 結果とコミット
## 未確認の点や残したこと

- 頼まれたこと: 依頼の目的と完了条件を 2〜4 行で
- 決めたこと: user や coordinator が選んだ案と、選ばなかった案、その理由。途中の報告で出た調査の結論も含める。誰が決めたかが書かれていれば添える
- 結果とコミット: ブランチ・worktree・コミットのハッシュ・テストの結果。最後の写しは消さずに残るので、そこに詳しく書かれていることは短く済ませてよい
- 未確認の点や残したこと: 確かめていないこと、後に回したこと、coordinator や user に頼んだこと
- 最後の写しに無く、途中の写しにだけある内容には、行末に（途中の報告: <ファイル名>）を添える
- 入力に書かれていないことは書かない。推測で補わない。当てはまるものが無い節には「なし」と書く
- ハッシュ・パス・コマンド・数値は入力のまま写す
- 前置きや結びの文は書かない。全体で 60 行以内にする`;
// 要約の打ち切りは perl の alarm（終了コード 142）で行う。JS の timer は、判定の git・gh を spawnSync で待つ間は動かず、
// 打ち切りが遅れるため
const ALARM_SCRIPT = 'alarm shift; exec @ARGV or die "exec: $!\\n"';
const TIMED_OUT = 128 + constants.signals.SIGALRM;

// 一覧の「捨てると失うコミットがある thread」に出す、失うコミットの件名の数（新しい順）
const DISCARD_SHOWN = 3;
// 引き継ぎの片付けは haiku の要約で数十秒〜2 分かかるので、それを待てる長さにする
const LOCK_WAIT_SEC = 180;
// 見張りの知らせの目印。--merged の出力でも、どの入力で結果が届くかを示すのに使う（bin/pr-watch と同じ）
const PR_TAG = "[local-projects pr]";

// relay は、回送に添えたファイルを送り先の project の relays/<回送 id>/ に写し、受けた coordinator は thread の brief に
// 写しのパスを書く。台帳は持たず、brief.md から指されているかで使っているかを見る。届いてすぐは、thread を起動する前
// （user に報告して返事を待つ間など）なので消さない
const RELAY_KEEP_DAYS = 7;
const RELAY_RULE = `届いてから ${RELAY_KEEP_DAYS} 日を過ぎ、片付けていない thread の brief.md に書かれていない`;

// 先頭のコミットを含む PR（コミットの associatedPullRequests）を取る。ブランチを head に持つ PR のほか、自分の PR を持たない
// ブランチ（検証用のブランチ、統合ブランチに merge commit で入った agent slot のブランチ）と、PR の head より遅れたローカルの
// ブランチも拾う。squash merge で default branch に入らなかったコミットでも、マージ済みの PR を返す。
// PR の検索（is:pr <SHA>）は使わない。本文やコメントに SHA が書かれているだけの PR も返し、未マージのブランチをマージ済みと誤るため。
// GitHub に無いコミット（push していない・push したブランチを GitHub で消した）は object が null になる。
// 閉じた（マージしていない）PR は、その先頭のコミットにも associatedPullRequests が返さないので、unmerged になる
const PR_QUERY = `query($owner: String!, $name: String!, $oid: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) { ... on Commit { associatedPullRequests(first: 50) { nodes { number state isInMergeQueue } } } }
  }
}`;

type PrState = { kind: "merged" | "queued"; number: string } | { kind: "open" | "unmerged" | "missing" };
type Worktree = { path: string; repo: string; branch: string };
// 未マージで push していないコミットがあるので残す worktree。sha は一覧に記録し、--discard-unmerged で消す直前に比べる。
// log は消すと失うコミット（git log --format='%h %s' <先頭> --not --remotes。新しい順に 1 行ずつ）
type Unpushed = Worktree & { sha: string; log: string };
// 報告の写しの判定。どちらも古い順。drops は中身がほかに含まれるので消す写し、keeps は残す写し（2 つ以上なら要約を作る）
type ReportsJudgment = { drops: string[]; keeps: string[] };

// bash の ${s:0:n} と同じく文字（コードポイント）で数える
const headChars = (text: string, n: number): string => [...text].slice(0, n).join("");
// jq の真偽（null と false のほかは真）
const jqTruthy = (value: unknown): boolean => value !== undefined && value !== null && value !== false;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
// ${path##*/}（末尾が / なら空）
const lastSegment = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

// ファイルの中身。末尾の改行は落とす（含まれるかの判定が、末尾の改行の有無で外れないようにする）
function readText(path: string): string {
  return readFileSync(path, "utf8").replace(/\n+$/, "");
}

// bash の [[ -s ]]。無いものは空とみなす
function nonEmptyFile(path: string): boolean {
  try {
    return statSync(path).size > 0;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw e;
  }
}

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

// フォルダの中の名前を、bash の glob と同じく . で始まるものを除いてコードポイント順に
function sortedNames(dir: string): string[] {
  return visibleNames(dir).sort(compareCodePoints);
}

// git・gh・ps を、stdin を渡さずに起こす。stdout は成功のときに読み、stdout と stderr を合わせたもの（$(… 2>&1) と同じく末尾の
// 改行を落とす）は失敗の理由と、出力の有無を見る判定に使う
function run(command: string, args: string[], cwd?: string): { ok: boolean; stdout: string; out: string } {
  const result = spawnSync(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: CHILD_MAX_BUFFER });
  const failure = spawnFailure(result);
  const stdout = result.stdout ?? "";
  const out = `${stdout}${result.stderr ?? ""}`.replace(/\n+$/, "") || (failure ?? "");
  return { ok: failure === null, stdout, out };
}

const git = (path: string, ...args: string[]) => run("git", ["-C", path, ...args]);

// GraphQL の応答から、先頭のコミットの PR の状態を決める。マージ済みの PR があれば merged、無くて merge queue 中の PR があれば
// queued、無くて open の PR があれば open、どれも無ければ unmerged、コミットが GitHub に無ければ missing
function prStateOf(response: unknown): PrState {
  const commit = jqField(jqField(jqField(response, "data"), "repository"), "object");
  if (commit === null) return { kind: "missing" };
  const nodes = jqField(jqField(commit, "associatedPullRequests"), "nodes");
  const prs: unknown[] = Array.isArray(nodes) ? nodes : [];
  const merged = prs.find((pr) => jqField(pr, "state") === "MERGED");
  if (merged !== undefined) return { kind: "merged", number: jqRaw(jqField(merged, "number")) };
  const queued = prs.find((pr) => jqField(pr, "state") === "OPEN" && jqTruthy(jqField(pr, "isInMergeQueue")));
  if (queued !== undefined) return { kind: "queued", number: jqRaw(jqField(queued, "number")) };
  if (prs.some((pr) => jqField(pr, "state") === "OPEN")) return { kind: "open" };
  return { kind: "unmerged" };
}

// 先頭のコミットを GitHub の PR で確かめる。gh を 1 回だけ呼ぶ。失敗したら gh の出力を理由にする
function prMergeState(repo: string, sha: string): { ok: true; state: PrState } | { ok: false; reason: string } {
  // {owner}・{repo} は gh が作業フォルダの repo に置き換える。-F は数字に見える値を数にするので、コミットは -f で渡す
  const ran = run("gh", ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `oid=${sha}`, "-f", `query=${PR_QUERY}`], repo);
  if (!ran.ok) return { ok: false, reason: ran.out };
  try {
    return { ok: true, state: prStateOf(JSON.parse(ran.stdout)) };
  } catch {
    // JSON でない・形の違う応答は、どこが違っても同じく読めない応答として理由に出す
    return { ok: false, reason: `応答を読めない: ${ran.out}` };
  }
}

// 取り込みを確かめる先。origin/HEAD が分かればローカルと origin の両方、分からなければローカルの main だけ
function defaultRefs(repo: string): string[] {
  const ran = git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  const remote = ran.stdout.replace(/\n+$/, "");
  if (ran.ok && remote !== "") return [remote.startsWith("origin/") ? remote.slice("origin/".length) : remote, remote];
  return ["main"];
}

// 報告の写しを、消すもの（drops）と残すもの（keeps）に分ける。ファイルには触らない。
// 写しの名前は bin/report が付ける <UTC の時刻>-<status>.md（同じ秒の 2 つ目からは -2・-3）で、ほかの名前のファイルは数えない。
// 最後の写しは必ず残す（status.json の detail が名前で指している）。ほかの写しは新しい順に、残すと決めたファイル
// （report.md・最後の写し・それまでに残すと決めた写し）のどれかに中身がそのまま含まれれば消す。消す写しの中身は
// 必ず残るファイルにあるので、何も失わない。「含まれる」は文字の並びがそのまま現れることだけで、1 行でも書き換えた写しは残す
function judgeReports(dir: string): ReportsJudgment {
  if (!isDirectory(`${dir}/reports`)) return { drops: [], keeps: [] };
  // 時刻、同じ秒の何番目か、名前の順に並べる。名前の順だけだと、-2 の付いた写しが付かない写しより前に来る
  const sorted = visibleNames(`${dir}/reports`)
    .flatMap((name) => {
      const m = /^([0-9]{8}T[0-9]{6}Z)-(done|blocked|needs-you|waiting)(-([1-9][0-9]*))?\.md$/.exec(name);
      return m === null ? [] : [{ name, at: m[1], seq: Number(m[4] ?? "1") }];
    })
    .sort((a, b) => compareCodePoints(a.at, b.at) || a.seq - b.seq || compareCodePoints(a.name, b.name))
    .map(({ name }) => `${dir}/reports/${name}`);
  if (sorted.length === 0) return { drops: [], keeps: [] };
  const keptTexts: string[] = [];
  if (isFileOrThrow(`${dir}/report.md`)) keptTexts.push(readText(`${dir}/report.md`));
  const last = sorted[sorted.length - 1];
  const keeps = [last];
  keptTexts.push(readText(last));
  const drops: string[] = [];
  for (let i = sorted.length - 2; i >= 0; i--) {
    const text = readText(sorted[i]);
    if (keptTexts.some((kept) => kept.includes(text))) {
      drops.unshift(sorted[i]);
    } else {
      keeps.unshift(sorted[i]);
      keptTexts.push(text);
    }
  }
  return { drops, keeps };
}

// 一覧に出す、報告の写しをどうするかの説明。何もしないときは空
function reportsText({ drops, keeps }: ReportsJudgment): string {
  const drop = drops.length;
  const keep = keeps.length;
  const summary = `${SUMMARY_MODEL} で summary.md を作って、最後の 1 つのほかを消す（要約に失敗したら残す）`;
  if (keep >= 2 && drop > 0) return `報告の写し ${drop + keep} つのうち、後の写しか report.md に中身が含まれる ${drop} つを消し、残る ${keep} つから ${summary}`;
  if (keep >= 2) return `報告の写し ${keep} つから ${summary}`;
  if (drop > 0) return `報告の写し ${drop + keep} つのうち、後の写しか report.md に中身が含まれる ${drop} つを消す`;
  return "";
}

// 片付け済みの thread の写しで何もしない理由。減らすなら null。
// summary.md があれば、写しが残っていても触らない（前に要約した写しを、別の要約で上書きしない）
// 理由は一覧の件数の振り分けで比べるので、文字の誤りを型の検査で止められるよう、決まった文字だけにする
type DeletedSkip = "summary.md がある" | "写しが無い" | "写しが 1 つ";
function deletedSkipOf(dir: string, reports: ReportsJudgment): DeletedSkip | null {
  if (existsSync(`${dir}/summary.md`)) return "summary.md がある";
  if (reports.drops.length + reports.keeps.length === 0) return "写しが無い";
  if (reports.drops.length === 0 && reports.keeps.length < 2) return "写しが 1 つ";
  return null;
}

// 残す thread を、理由の種類ごとに出た順にまとめる
class KindGroups {
  readonly ids = new Map<string, string[]>();
  add(id: string, kinds: readonly string[]): void {
    for (const kind of kinds) {
      const ids = this.ids.get(kind);
      if (ids === undefined) this.ids.set(kind, [id]);
      else ids.push(id);
    }
  }
  text(): string {
    return [...this.ids].map(([kind, ids]) => `${kind} ${ids.join("・")}`).join(" / ");
  }
}

// thread 1 本の判定の結果。一覧と削除が読む
class Judgment {
  // 残す理由と、その種類（重ねない）。短い一覧で、残す thread を種類ごとにまとめる
  readonly problems: string[] = [];
  readonly kinds: string[] = [];
  // 消すものの説明と、短い一覧に出す説明（どの thread にも決まって行うことは入れない）
  readonly actions: string[] = [];
  readonly notes: string[] = [];
  // 消す worktree（取り込み済みを確かめた worktree と、未マージで push 済みの worktree）。pushed は後者で、--merged は
  // マージと結び付けられないので取り込み済みに数えない
  readonly worktrees: (Worktree & { pushed: boolean })[] = [];
  // worktrees.txt に 1 行以上の記録があるか
  recorded = false;
  // 取り込み済みと確かめた根拠。--merged は一覧を出さないので、結果の行に添える
  readonly mergedNotes: string[] = [];
  // 未マージの理由が merge queue 中の PR である worktree の PR
  readonly queued: { repo: string; number: string }[] = [];
  readonly unpushed: Unpushed[] = [];
  terminal = "";
  // hc の .state（live・finished など）。terminal がもう無ければ空
  terminalState = "";
  // 引き継ぎ先が残っているので残すか。--merged は、同じ回で引き継ぎ先と一緒に消えたかを見てから残す理由に出す
  awaitsSuccessor = false;
  // ask で作った質問だけの行（claude が動いていない）か
  questionOnly = false;
  // 消す claude の一時フォルダ（消さないとき・見つからないときは空）と、消さない理由（見つからないときは空）
  scratch = "";
  scratchNote = "";
  // --discard-unmerged で捨てたブランチと先頭の SHA。結果の行に添える
  discardNotes = "";

  addProblem(reason: string, kind: string): void {
    this.problems.push(reason);
    if (!this.kinds.includes(kind)) this.kinds.push(kind);
  }
  // 短い一覧での説明を 2 つ目に渡す。省くと 1 つ目と同じで、空なら短い一覧には出さない
  addAction(action: string, note = action): void {
    this.actions.push(action);
    if (note !== "") this.notes.push(note);
  }
  get kept(): boolean {
    return this.problems.length > 0;
  }
  // 残す理由が merge queue 中の PR だけか（マージされれば消せるか）
  get queuedOnly(): boolean {
    return this.queued.length > 0 && this.problems.length === this.queued.length;
  }
  // 残す理由が、未マージで push していないコミットがある worktree だけか（--discard-unmerged で捨てれば消せるか）
  get unpushedOnly(): boolean {
    return this.unpushed.length > 0 && this.problems.length === this.unpushed.length;
  }
  get unpushedShas(): string {
    return this.unpushed.map((u) => u.sha).join(" ");
  }
  // 一覧の「捨てると失うコミットがある thread」に出す、worktree ごとのブランチと失うコミットの数・件名
  unpushedText(): string {
    return this.unpushed
      .map((u) => {
        const commits = u.log.split("\n").map((line) => line.replace(/^[ \t]+|[ \t]+$/g, ""));
        let shown = commits.slice(0, DISCARD_SHOWN).join(" / ");
        if (commits.length > DISCARD_SHOWN) shown += ` / ほか ${commits.length - DISCARD_SHOWN} 個`;
        return `ブランチ ${u.branch} に push していないコミット ${commits.length} 個（${shown}）`;
      })
      .join(" / ");
  }
  // --merged で、消せる判定の thread を消さないなら、その理由を残す理由に足して true を返す（副作用がある。1 回だけ呼ぶ）。
  // 消してよければ何も足さずに false。取り込み済みを確かめた worktree が 1 つも無い thread は、マージと結び付けられない
  keepIfMergeUnconfirmed(): boolean {
    const pushed = this.worktrees.filter((w) => w.pushed).length;
    if (this.worktrees.length - pushed !== 0) return false;
    if (this.questionOnly) {
      this.addProblem("回答済みの質問だけの行（マージと関係しないので、引き継ぎのときに片付ける）", "回答済みの質問だけの行（引き継ぎで片付ける）");
    } else if (pushed > 0) {
      this.addProblem(
        "worktree が未マージ・push 済みのものだけで、マージを確かめられない（引き継ぎのときに片付ける）",
        "未マージ・push 済みだけでマージを確かめられない（引き継ぎで片付ける）",
      );
    } else if (this.recorded) {
      this.addProblem("記録した worktree がもう無く、マージを確かめられない", "記録した worktree がもう無くマージを確かめられない");
    } else {
      this.addProblem("worktree の記録が無く、マージを確かめられない", "worktree の記録が無くマージを確かめられない");
    }
    return true;
  }
}

// 終わるとき（成功・失敗・シグナル）に消すもの
let summaryDir: string | null = null;
let heldLock: string | null = null;

// 消す呼び出しを project に 1 本ずつにする lock。mkdir で取り、中に持ち主の PID を書く。持ち主がもう動いていなければ
// （kill -9 などで残った）取り直す。<待つ秒数> の間に取れなければ false。待ちはテストの偽物の sleep を通らない本物の時間
async function takeLock(lockDir: string, waitSec: number): Promise<boolean> {
  const deadline = Date.now() + waitSec * 1000;
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    // 作った直後で pid をまだ書いていない lock は、持ち主が動いているとみなす
    const owner = firstLineOf(`${lockDir}/pid`);
    if (/^[0-9]+$/.test(owner) && !processAlive(Number(owner))) {
      rmSync(lockDir, { recursive: true, force: true });
      continue;
    }
    if (Date.now() >= deadline) return false;
    await sleep(1000);
  }
  heldLock = lockDir;
  writeFileSync(`${lockDir}/pid`, `${process.pid}\n`);
  return true;
}

// kill -0 と同じ。送れない理由（ESRCH・EPERM など）を問わず、動いていないとみなす
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

class Cleanup {
  readonly deletedDir: string;
  // 一覧を出さずに消すのを防ぐため、一覧の「消せる」に載せた id をここに残す。消すのは 1 回だけに使う。
  // 「捨てると失うコミットがある thread」は「discard <id> <worktree の先頭の SHA>...」の行で残し、id の行と取り違えないようにする。
  // 2 つの欄は別の呼び出しで消すので、欄ごとに 1 回だけ使う。
  // --deleted の一覧は別のファイルに残し、片付けの一覧と取り違えないようにする
  readonly listed: string;
  readonly lockDir: string;
  // 結果の行。要約の結果を足してから最後にまとめて出す
  readonly lines: string[] = [];
  // --handoff は、消した thread を id だけで出し、行は何かあったものだけを出す。消した thread の id と、
  // 片付けて何も残らなかった行の番号を持つ
  readonly removedIds: string[] = [];
  readonly removedCleanly = new Set<number>();
  // 裏で回している要約。index は結果を足す行の番号、dir は要約する thread の（移した後の）フォルダ
  readonly pending: { index: number; dir: string; result: Promise<string> }[] = [];
  private running: Promise<string>[] = [];

  readonly projectDir: string;
  readonly deletedMode: boolean;
  readonly discardMode: boolean;
  // thread の terminal を止めるときに hc へ呼び出し元として渡す terminal（removeThread）。空なら渡さない
  readonly coordinatorTerminal: string;

  constructor(projectDir: string, deletedMode: boolean, discardMode: boolean, coordinatorTerminal: string) {
    this.projectDir = projectDir;
    this.deletedMode = deletedMode;
    this.discardMode = discardMode;
    this.coordinatorTerminal = coordinatorTerminal;
    this.deletedDir = `${projectDir}/threads/.deleted`;
    this.listed = `${projectDir}/${deletedMode ? "cleanup-deleted-listed" : "cleanup-listed"}`;
    this.lockDir = `${projectDir}/cleanup.lock`;
  }

  threadDir(id: string): string {
    return `${this.projectDir}/threads/${id}`;
  }

  threadExists(id: string): boolean {
    return isFileOrThrow(`${this.threadDir(id)}/thread.json`);
  }

  titleOf(id: string): string {
    return jqRaw(jqField(readJson(`${this.threadDir(id)}/thread.json`), "title"));
  }

  threadIds(): string[] {
    return sortedNames(`${this.projectDir}/threads`).filter((name) => /^t[0-9]+$/.test(name) && this.threadExists(name));
  }

  // 待って取れなければ、何も消さずに終わる
  async takeLockOrExit(): Promise<void> {
    if (!(await takeLock(this.lockDir, LOCK_WAIT_SEC))) {
      console.error(
        `ほかの片付け（見張り・引き継ぎ・--merged など）が ${LOCK_WAIT_SEC} 秒たっても終わらないので、何も消していません。少し置いて同じコマンドを呼び直してください`,
      );
      process.exit(1);
    }
  }

  makeSummaryDir(): void {
    summaryDir = mkdtempSync(join(tmpdir(), "tmp."));
  }

  // thread の claude の会話の一時フォルダ（scratchpad と、裏で動かしたコマンドの出力の tasks/）を探す。
  // Claude Code は <CLAUDE_CODE_TMPDIR か /tmp>/claude-<uid>/<作業フォルダの絶対パスの英数字以外を - にした名前>/<会話の id>/ に作り、
  // セッションが終わっても消さない（消えるのは macOS の tmp_cleaner の 3 日・Claude Code の保持期間の掃除・再起動だけ）。
  // --resume で再開しても会話の id は変わらないので、thread 1 本につき 1 つ。起動のたびに別の id の空のフォルダもできるが、それは消さない。
  // 会話の id だけで探さず、thread のフォルダの名前の下だけを見る。thread.json の id が誤っていても、ほかの作業フォルダのものを消さないため
  judgeScratchpad(id: string, j: Judgment): void {
    const dir = this.threadDir(id);
    const session = jqRawOrEmpty(jqField(readJson(`${dir}/thread.json`), "sessionId"));
    // 空や ../ を含む id でパスを組み立てると、消す範囲が thread の外に広がる
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(session)) {
      j.scratchNote = `thread.json の会話の id（${session || "なし"}）が UUID の形でない`;
      return;
    }
    const base = process.env.CLAUDE_CODE_TMPDIR || "/tmp";
    if (!base.startsWith("/")) {
      j.scratchNote = `CLAUDE_CODE_TMPDIR（${base}）が絶対パスでない`;
      return;
    }
    const root = `${base.replace(/\/$/, "")}/claude-${process.getuid?.()}`;
    // 作業フォルダはシンボリックリンクを解いた形で記録されうるので、両方を見る
    for (const path of [dir, realpathSync(dir)]) {
      // Claude Code は 200 文字を超える名前を先頭 200 文字と - とハッシュにし、英数字以外を UTF-16 の単位で - にする。どちらも実物で確かめていない
      if (Buffer.byteLength(path) > 200 || /[^\x20-\x7e]/.test(path)) {
        j.scratchNote = "thread のフォルダのパスが 200 文字を超えるか ASCII 以外の文字を含み、名前を確かめられない";
        return;
      }
      const folder = `${root}/${path.replace(/[^a-zA-Z0-9]/g, "-")}`;
      for (const link of [folder, `${folder}/${session}`]) {
        if (isSymlink(link)) {
          j.scratchNote = `${link} がシンボリックリンク`;
          return;
        }
      }
      if (isDirectory(`${folder}/${session}`)) {
        j.scratch = `${folder}/${session}`;
        return;
      }
    }
  }

  judgeWorktree(path: string, j: Judgment): void {
    // 記録の誤りや git の失敗は、まれで中身がまちまちなので、短い一覧では 1 つの種類にまとめる
    const broken = "記録した worktree を確かめられない";
    if (!path.startsWith("/")) {
      j.addProblem(`worktrees.txt の ${path} が絶対パスでない`, broken);
      return;
    }
    // coordinator が手で消した後など。何が消えたか分からないので、ブランチにも触らない
    if (!existsSync(path)) {
      j.addAction(`worktree ${path} はもう無い（ブランチは確かめていない）`, `worktree ${lastSegment(path)} はもう無い（ブランチは確かめていない）`);
      return;
    }
    const parsed = git(path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--abbrev-ref", "HEAD");
    if (!parsed.ok) {
      j.addProblem(`${path} を git の worktree として読めない: ${headChars(parsed.out, 200)}`, broken);
      return;
    }
    const [top = "", common = "", branch = ""] = parsed.stdout.split("\n").map((line) => line.replace(/^[ \t]+|[ \t]+$/g, ""));
    const repo = common.endsWith("/.git") ? common.slice(0, -"/.git".length) : common;
    // 元の checkout と、worktree の中のフォルダは消さない。記録の誤りで repo ごと消すのを防ぐ
    if (top === repo) {
      j.addProblem(`${path} は元の checkout（${repo}）で、git worktree add で作った worktree ではない`, broken);
      return;
    }
    if (top !== realpathSync(path)) {
      j.addProblem(`${path} は worktree の最上位（${top}）ではない`, broken);
      return;
    }
    if (branch === "HEAD") {
      j.addProblem(`${path} がブランチに乗っていない（detached HEAD）`, broken);
      return;
    }
    const refs = defaultRefs(repo);
    // default branch そのものは、自分の祖先なので取り込み済みに見える。消さない
    if (branch === refs[0]) {
      j.addProblem(`${path} は default branch（${branch}）を checkout している`, broken);
      return;
    }
    if (j.worktrees.some((w) => w.path === top) || j.unpushed.some((u) => u.path === top)) return;
    const status = git(path, "status", "--porcelain");
    if (!status.ok) {
      j.addProblem(`${path} の git status が失敗: ${headChars(status.out, 200)}`, broken);
      return;
    }
    if (status.out !== "") {
      j.addProblem(`${path} に未コミットの変更がある`, "未コミットの変更");
      return;
    }
    const tip = git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    if (!tip.ok) throw new Error(`ブランチ ${branch} の先頭のコミットを読めません: ${headChars(tip.out, 200)}`);
    const sha = tip.stdout.replace(/\n+$/, "");
    let merged = refs.find((ref) => git(repo, "merge-base", "--is-ancestor", sha, ref).ok);
    let mergedText = merged === undefined ? "" : `${merged} に取り込み済み`;
    let pushed = false;
    // squash merge のブランチは default branch の祖先にならず、merge commit でも手元の origin/main が古ければ祖先に見えないので、
    // マージ済みの PR を探す。マージの後にコミットを足したブランチは先頭がどの PR にも含まれないので、マージ済みとみなさない
    if (merged === undefined) {
      const pr = prMergeState(repo, sha);
      if (!pr.ok) {
        j.addProblem(`ブランチ ${branch} のマージを gh で確かめられない: ${headChars(pr.reason, 200)}`, "マージを gh で確かめられない");
        return;
      }
      switch (pr.state.kind) {
        case "merged":
          mergedText = `PR #${pr.state.number} がマージ済み`;
          break;
        case "queued":
          j.addProblem(`ブランチ ${branch} が未マージ（PR #${pr.state.number} が merge queue 中）`, "merge queue 中");
          j.queued.push({ repo, number: pr.state.number });
          return;
        // マージしない前提のブランチ（試し・閉じた PR・やめた作業）でも、push 済みで GitHub にもあり、open の PR が無ければ、
        // 消して失うものは無い（リモートのブランチは消さないので git worktree add <path> <リモート>/<ブランチ> で戻せる）。
        // GitHub にコミットが無い（missing）なら、手元の remote-tracking の参照が古いだけかもしれないので、push 済みとみなさない。
        // push していないコミットがあれば、消すとそれを失うので残し、--discard-unmerged で捨てられるように控える。
        // push していない先頭のコミットは GitHub に無い（missing）ので、missing でも数える
        case "unmerged":
        case "missing": {
          const log = git(repo, "log", "--format=%h %s", sha, "--not", "--remotes");
          if (!log.ok) {
            j.addProblem(`ブランチ ${branch} が push 済みかを git で確かめられない: ${headChars(log.out, 200)}`, broken);
            return;
          }
          if (log.out !== "") {
            j.addProblem(`ブランチ ${branch} が未マージ`, "未マージ");
            j.unpushed.push({ path: top, repo, branch, sha, log: log.out });
            return;
          }
          if (pr.state.kind === "missing") {
            j.addProblem(`ブランチ ${branch} が未マージ`, "未マージ");
            return;
          }
          pushed = true;
          break;
        }
        case "open":
          j.addProblem(`ブランチ ${branch} が未マージ`, "未マージ");
          return;
      }
    }
    j.worktrees.push({ path: top, repo, branch, pushed });
    // 短い一覧では、worktree をフォルダの名前（thread が作る worktree なら <repo の名前>=tmp-<slug>）で示す
    if (pushed) {
      j.addAction(
        `worktree ${top} とブランチ ${branch} を消す（未マージ・push 済み。リモートのブランチは残る）`,
        `worktree ${lastSegment(top)} とブランチ ${branch} を消す（未マージ・push 済み。リモートのブランチは残る）`,
      );
      j.mergedNotes.push(`ブランチ ${branch} は未マージ・push 済み（リモートのブランチは残る）`);
    } else {
      j.addAction(`worktree ${top} とブランチ ${branch} を消す（${mergedText}）`, `worktree ${lastSegment(top)} とブランチ ${branch} を消す（${mergedText}）`);
      j.mergedNotes.push(`ブランチ ${branch} は ${mergedText}`);
    }
  }

  judgeThread(id: string): Judgment {
    const j = new Judgment();
    const dir = this.threadDir(id);
    const thread = readJson(`${dir}/thread.json`);
    j.terminal = jqRawOrEmpty(jqField(thread, "terminal"));
    const successor = jqRawOrEmpty(jqField(thread, "supersededBy"));
    // 質問だけの行は、回答済みなら消せる（報告も worktree も terminal も無い）
    if (jqRawOrEmpty(jqField(thread, "kind")) === "question") {
      if (isFileOrThrow(`${dir}/question.md`)) {
        j.addProblem("未回答の質問がある", "未回答の質問");
      } else {
        j.questionOnly = true;
        j.addAction("回答済みの質問だけの行", "");
      }
      return j;
    }
    let got: unknown = null;
    if (j.terminal !== "") {
      const result = hostGet(j.terminal, "ignore");
      // 3 は not_found（再起動で消えた・rm 済み）。それ以外の失敗で状態が分からないまま消すと、作業中の thread を消しかねない
      if (result.ok) {
        got = JSON.parse(result.json);
        j.terminalState = jqRaw(jqField(got, "state"));
        // 番号が別の terminal を指していたら（hc の番号が振り直されたなど）、それを止めてしまうので消さない。起動フォルダの末尾の
        // <project>/threads/<id> だけを比べる。worktree の .local は元の checkout への symlink なので、同じフォルダでもパスが違うことがある
        if (!jqRawOrEmpty(jqField(got, "cwd")).endsWith(`/${basename(this.projectDir)}/threads/${id}`)) {
          j.addProblem(`terminal ${j.terminal} の起動フォルダがこの thread のフォルダでない`, "terminal がこの thread のものでない");
          return j;
        }
      } else if (result.code !== 3) {
        j.addProblem(`terminal ${j.terminal} の状態を確かめられない（hc get が exit ${result.code}）`, "terminal の状態を確かめられない");
        return j;
      }
    }
    let reportAt = "";
    if (successor !== "") {
      if (isFileOrThrow(`${this.threadDir(successor)}/thread.json`)) {
        j.addProblem(`${successor} に引き継いだ（${successor} を片付けるときに一緒に片付ける）`, "引き継ぎ先が残っている");
        j.awaitsSuccessor = true;
        return j;
      }
    } else {
      if (!isFileOrThrow(`${dir}/status.json`)) {
        j.addProblem("報告が無い", "報告が無い");
        return j;
      }
      const status = readJson(`${dir}/status.json`);
      const reportStatus = jqRaw(jqField(status, "status"));
      reportAt = jqRaw(jqField(status, "at"));
      if (reportStatus !== "done") {
        j.addProblem(`最後の報告が ${reportStatus}`, `最後の報告が ${reportStatus}`);
        return j;
      }
      // done の後に coordinator が書いた質問。片付けると一覧から消え、user が読めなくなる
      if (isFileOrThrow(`${dir}/question.md`)) {
        j.addProblem("未回答の質問がある", "未回答の質問");
        return j;
      }
    }
    if (j.terminalState === "live") {
      let state = jqRawOrEmpty(jqField(jqField(got, "status"), "state"));
      // done を報告したターンで run_in_background のコマンドかバックグラウンドの subagent を起動したまま終えると、ターンが終わっても
      // working と出続ける。作業は済んでいるので、ほかの done の thread と同じく判定する（terminal を終わらせるとそれも止まる。
      // 前のターンで起動したものは done と出るので、これまでも止めていた）。done の後に追加の依頼を受けていれば下で残す
      if (state === "working" && turnEnded(jqRawOrEmpty(jqField(thread, "sessionId"))) === true) {
        j.addAction(
          "claude はターンを終えているが、バックグラウンドで動いているコマンドか subagent があり、terminal を終わらせると止まる",
          "バックグラウンドで動いているコマンドも止まる",
        );
        state = "";
      }
      const busy = new Map([
        ["working", "作業中"],
        ["blocked", "許可待ち"],
        ["error", "エラー"],
      ]).get(state);
      if (busy !== undefined) {
        j.addProblem(busy, busy);
        return j;
      }
    }
    // message と thread の入力の hook は報告の印を消す（返事だけで答えたターンの後は Stop の hook が done に置き直す）。
    // 印の時刻が合わなければ、done の後に続きを頼まれている。
    // terminal が無い・止まっていても、入力の hook が input-id を残していれば（入力で印を消す版の hook が動いた）印で見分ける。
    // 見ないと、続きの作業の途中で terminal が消えた thread が、status.json の done だけで消せる側に入る。
    // input-id の無い thread は入力で印が消えない版で報告したので、これまでどおり terminal が動いているときだけ見る。
    // 引き継いだ thread には送らないので見ない
    if (successor === "" && (j.terminalState === "live" || existsSync(`${dir}/${INPUT_ID_FILE}`))) {
      const mark = currentReportOf(dir);
      const space = mark.indexOf(" ");
      if ((space === -1 ? mark : mark.slice(space + 1)) !== reportAt) {
        j.addProblem("done の報告の後に追加の依頼を受けている", "done の後に追加の依頼");
        return j;
      }
    }
    const recordFile = `${dir}/worktrees.txt`;
    const paths = isFileOrThrow(recordFile)
      ? readFileSync(recordFile, "utf8")
          .split("\n")
          .map((line) => line.replace(/^[ \t]+|[ \t]+$/g, ""))
          .filter((line) => line !== "")
      : [];
    if (paths.length === 0) {
      j.addAction("worktree の記録なし（thread だけ片付ける）", "");
      return j;
    }
    j.recorded = true;
    for (const path of paths) this.judgeWorktree(path, j);
    return j;
  }

  // 消せる thread だけ、一時フォルダを探して、消すものの説明に足す。
  // discard を渡すと（--discard-unmerged）、残す理由が push していないコミットだけの thread の、その worktree も消すものに入れる。
  // push していないコミットが無くなった thread は、捨てるのではなく id つきの呼び出しで消すものなので、残す理由を足す
  judge(id: string, discard = false): Judgment {
    const j = this.judgeThread(id);
    if (discard) {
      if (j.unpushedOnly) {
        for (const u of j.unpushed) j.worktrees.push({ path: u.path, repo: u.repo, branch: u.branch, pushed: false });
        j.discardNotes = `${j.unpushed.map((u) => `ブランチ ${u.branch}（先頭 ${u.sha}）を捨てた`).join(" / ")}（gc までは git branch <ブランチ> <SHA> で戻せる）`;
        j.problems.length = 0;
        j.kinds.length = 0;
      } else if (!j.kept) {
        j.addProblem("捨てると失うコミットが無い（id を付けずに呼んで一覧を出し直すと、消せる側に出る）", "捨てると失うコミットが無い");
      }
    }
    // 質問だけの行は claude を動かしていないので、一時フォルダも報告の写しも引き継ぎ元も無い
    if (j.kept || j.questionOnly) return j;
    this.judgeScratchpad(id, j);
    if (j.scratch !== "") j.addAction(`Claude の一時フォルダ ${j.scratch}（scratchpad など）を消す`, "");
    else if (j.scratchNote !== "") j.addAction(`Claude の一時フォルダは消さない（${j.scratchNote}）`);
    const reports = reportsText(judgeReports(this.threadDir(id)));
    if (reports !== "") j.addAction(reports, "");
    const predecessors = this.predecessorsOf(id);
    if (predecessors.length > 0) j.addAction(`引き継ぎ元の ${predecessors.join("・")} も一緒に片付ける`);
    return j;
  }

  // この thread に引き継いだ thread（thread.json の supersededBy がこの id）の id
  predecessorsOf(id: string): string[] {
    return sortedNames(`${this.projectDir}/threads`).filter(
      (name) =>
        /^t[0-9]+$/.test(name) && this.threadExists(name) && jqField(readJson(`${this.threadDir(name)}/thread.json`), "supersededBy") === id,
    );
  }

  // worktree → ブランチ → terminal → 一時フォルダ → フォルダの順に片付け、結果の文を返す。途中で失敗したら後の手順を行わずに
  // thread を残し（removed が false）、もう一度試せるようにする。ただし一時フォルダを消しきれなくても、thread の片付けは続ける
  // （一時フォルダは放っておいても数日で消える）。worktree は --force を付けず、変更が残っていれば git に断らせる。
  // ブランチは取り込みを確かめた後なので -D で消す（-d は HEAD か upstream と比べるので、origin/main にだけ取り込まれたブランチを断る）
  removeThread(id: string, j: Judgment): { removed: boolean; outcome: string } {
    for (const w of j.worktrees) {
      const removed = git(w.repo, "worktree", "remove", w.path);
      if (!removed.ok) return { removed: false, outcome: `残した: worktree ${w.path} を消せない: ${headChars(removed.out, 200)}` };
      const deleted = git(w.repo, "branch", "-D", w.branch);
      if (!deleted.ok) return { removed: false, outcome: `残した: ブランチ ${w.branch} を消せない: ${headChars(deleted.out, 200)}` };
    }
    if (j.terminalState === "live") {
      // thread は coordinator の terminal を親として起動しているので、親が止めた扱いにさせ、片付けで止めた thread の「exited」の
      // 知らせを coordinator に届かせない。引き継ぎの補助など coordinator でない terminal から呼ばれても同じにする
      const killed = hostKillCaptured(j.terminal, this.coordinatorTerminal);
      if (!killed.ok) return { removed: false, outcome: `残した: terminal ${j.terminal} を終わらせられない: ${headChars(killed.output, 200)}` };
    }
    if (j.terminalState !== "") {
      const removed = hostRemoveCaptured(j.terminal);
      if (!removed.ok) return { removed: false, outcome: `残した: terminal ${j.terminal} を消せない: ${headChars(removed.output, 200)}` };
    }
    // claude を終わらせた後に消す。host の rm は終わった terminal しか消さないので、ここでは claude はもう動いていない
    let scratchResult = "";
    if (j.scratch !== "") {
      try {
        rmSync(j.scratch, { recursive: true, force: true });
      } catch (e) {
        scratchResult = ` / Claude の一時フォルダ ${j.scratch} を消しきれない: ${headChars((e as Error).message, 200)}`;
      }
    } else if (j.scratchNote !== "") {
      scratchResult = ` / Claude の一時フォルダは消していない: ${j.scratchNote}`;
    }
    // 既にあると、移す先の中へ入れてしまう
    const moved = `${this.deletedDir}/${id}`;
    if (existsSync(moved)) return { removed: false, outcome: `残した: ${moved} が既にあるので、フォルダを移せない` };
    mkdirSync(this.deletedDir, { recursive: true });
    renameSync(this.threadDir(id), moved);
    // 結果は短くするため、パスは project のフォルダからの形にし、一時フォルダは消せなかったときだけ書く
    return { removed: true, outcome: `片付けた（report.md などは threads/.deleted/${id} に残っています）${scratchResult}` };
  }

  // 移した後の thread のフォルダで、中身がほかに含まれる写しを消す。要約に渡す写し（残る写しが 2 つ以上なら）を keeps に、
  // 消した結果の説明を result に、消せなかったときだけその説明を error にも入れる。片付けの結果には error だけを出す
  // （中身は残るファイルにあるので、消せたことは伝えなくてよい）
  pruneReports(dir: string): { summarize: string[] | null; result: string; error: string } {
    const { drops, keeps } = judgeReports(dir);
    let result = "";
    let error = "";
    if (drops.length > 0) {
      try {
        for (const file of drops) rmSync(file, { force: true });
        result = `報告の写しのうち、後の写しか report.md に中身が含まれる ${drops.length} つを消した`;
      } catch (e) {
        error = `報告の写しのうち、中身がほかに含まれる写しを消しきれない: ${headChars((e as Error).message, 200)}`;
        result = error;
      }
    }
    return { summarize: keeps.length >= 2 ? keeps : null, result, error };
  }

  // 最後の結果の行の thread の要約を裏で回す。同時に SUMMARY_JOBS 本まで、走っていれば全部が終わるのを待ってから次を起こす
  async startSummary(dir: string, id: string, title: string, files: string[]): Promise<void> {
    if (this.running.length >= SUMMARY_JOBS) {
      await Promise.all(this.running);
      this.running = [];
    }
    const index = this.lines.length - 1;
    const result = summarizeThread(dir, id, title, files, index).catch((e: unknown) => {
      // 結果の行は「要約の結果が分からない」にし、理由はここで出す
      console.error(`cleanup: ${(e as Error).message}`);
      return "";
    });
    this.running.push(result);
    this.pending.push({ index, dir, result });
  }

  // judge で消せると判定した thread を消し、結果の行を足して、要約が要れば裏で回す。消せなかったら false。
  // 前置きを渡すと、結果の行の先頭（「: 」の後）に置く。消せたら、この thread に引き継いだ thread も判定し直して消す
  async removeAndRecord(id: string, title: string, j: Judgment, head = ""): Promise<boolean> {
    const prefix = head === "" ? "" : `${head} / `;
    const { removed, outcome } = this.removeThread(id, j);
    if (!removed) {
      this.lines.push(`- ${id}「${title}」: ${prefix}${outcome}`);
      return false;
    }
    const moved = `${this.deletedDir}/${id}`;
    const reports = this.pruneReports(moved);
    this.lines.push(`- ${id}「${title}」: ${prefix}${outcome}${reports.error === "" ? "" : ` / ${reports.error}`}`);
    this.removedIds.push(id);
    if (reports.error === "") this.removedCleanly.add(this.lines.length - 1);
    if (reports.summarize !== null) await this.startSummary(moved, id, title, reports.summarize);
    await this.removePredecessors(id);
    return true;
  }

  // 消した thread に引き継いだ thread を消す。引き継ぎ元の引き継ぎ元も、removeAndRecord から順にたどる。
  // 引き継ぎ元は作業中などで残すことがあり（user が手で再開した、など）、そのときは理由を行に出す。引き継ぎ先は消せているので失敗にしない
  async removePredecessors(removedId: string): Promise<void> {
    for (const id of this.predecessorsOf(removedId)) {
      const j = this.judge(id);
      const title = this.titleOf(id);
      if (j.kept) this.lines.push(`- ${id}「${title}」: 残した（引き継ぎ先 ${removedId} は片付けた）: ${j.problems.join(" / ")}`);
      else await this.removeAndRecord(id, title, j, `引き継ぎ先 ${removedId} と一緒に片付けた`);
    }
  }

  // 要約を待ち、その結果を行に足して、すべての行を返す
  async finishedLines(): Promise<string[]> {
    for (const { index, result } of this.pending) {
      const text = (await result) || "要約の結果が分からない（報告の写しは残っているはず）";
      // 写しを消さずに要約だけをした --deleted の行は「: 」で終わる
      this.lines[index] += this.lines[index].endsWith(":") ? ` ${text}` : ` / ${text}`;
    }
    return this.lines.length === 0 ? ["- なし"] : this.lines;
  }

  async printLines(): Promise<void> {
    for (const line of await this.finishedLines()) console.log(line);
  }

  // 直前の一覧に無い id があれば断って終わる。あれば一覧のうちこの呼び出しが使う欄を使い切り、要約の結果を置くフォルダを作る。
  // --discard-unmerged では、id ごとの一覧のときの先頭の SHA を、引数と同じ並びで返す
  async takeListed(ids: string[]): Promise<string[]> {
    const listedEntries = (): string[] =>
      isFileOrThrow(this.listed) ? readFileSync(this.listed, "utf8").split("\n").filter((line) => line !== "") : [];
    const entries = listedEntries();
    const listedShas: string[] = [];
    const unlisted: string[] = [];
    for (const id of ids) {
      if (this.discardMode) {
        const entry = entries
          .map((line) => /^[ \t]*(\S+)[ \t]+(\S+)[ \t]*(.*?)[ \t]*$/.exec(line))
          .find((m) => m !== null && m[1] === "discard" && m[2] === id);
        if (entry) listedShas.push(entry[3]);
        else unlisted.push(id);
      } else if (!entries.includes(id)) {
        unlisted.push(id);
      }
    }
    if (unlisted.length > 0) {
      const text = unlisted.join(" ");
      if (this.discardMode) {
        console.error(
          `直前の一覧の「捨てると失うコミットがある thread」に無い id があります: ${text}。何も消していません。id を付けずに呼んで一覧を出し直し、捨ててよいと user の承認を得てから呼び直してください（「消せる」の id は --discard-unmerged を付けずに呼ぶ）。`,
        );
      } else if (this.deletedMode) {
        console.error(
          `直前の --deleted の一覧の「写しを減らせる」に無い id があります: ${text}。何も変えていません。--deleted だけで呼んで一覧を出し直し、user の承認を得てから呼び直してください。`,
        );
      } else {
        console.error(
          `直前の一覧の「消せる」に無い id があります: ${text}。何も消していません。id を付けずに呼んで一覧を出し直し、user の承認を得てから呼び直してください。`,
        );
      }
      process.exit(1);
    }
    await this.takeLockOrExit();
    // 一覧は 1 回にだけ使う。残ったものをやり直すときは一覧から出し直す。もう一方の欄は、その欄を消す呼び出しのために残す。
    // lock を待つ間に、ほかの呼び出し（--handoff など）が一覧を消したり書き直したりしていることがあるので、読み直す
    const rest = listedEntries().filter((line) => line.startsWith("discard ") !== this.discardMode);
    if (rest.length > 0) writeFileSync(this.listed, `${rest.join("\n")}\n`);
    else rmSync(this.listed, { force: true });
    this.makeSummaryDir();
    return listedShas;
  }

  // 消せる回送の写しの id。読めない brief.md があったら、写しを消さずに note に理由を入れる。thread の id を渡すと、
  // その brief.md は見ない（一覧で、消せる thread を消した後を見積もる）
  judgeRelays(skip: readonly string[] = []): { drops: string[]; note: string } {
    const relays = `${this.projectDir}/relays`;
    if (!isDirectory(relays)) return { drops: [], note: "" };
    const briefs = sortedNames(`${this.projectDir}/threads`)
      .filter((name) => name.startsWith("t") && !skip.includes(name))
      .map((name) => `${this.threadDir(name)}/brief.md`)
      .filter((brief) => isFileOrThrow(brief));
    // 回送 id は UTC の時刻（YYYYmmddTHHMMSSZ）なので、文字の並びで比べられる
    const cutoff = new Date(Date.now() - RELAY_KEEP_DAYS * 86400 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z")
      .replace(/[-:]/g, "");
    const drops: string[] = [];
    for (const id of sortedNames(relays)) {
      if (!/^[0-9]{8}T[0-9]{6}Z$/.test(id) || compareCodePoints(id, cutoff) >= 0 || !isDirectory(`${relays}/${id}`)) continue;
      // grep -q と同じく、どれかの brief.md に書かれていれば、ほかに読めない brief.md があっても使っているとみなす
      let referred = false;
      let unreadable = false;
      for (const brief of briefs) {
        try {
          if (readFileSync(brief, "utf8").includes(`/relays/${id}`)) {
            referred = true;
            break;
          }
        } catch {
          unreadable = true;
        }
      }
      if (referred) continue;
      if (unreadable) return { drops: [], note: "読めない brief.md があるので、回送の写しを消していない" };
      drops.push(id);
    }
    return { drops, note: "" };
  }

  // judgeRelays を判定し直して、消せる写しを消し、結果を出す。id を渡すと、そのうちの消せるものだけを消す
  // （一覧に出したものだけを消す）。消すものも理由も無ければ何も出さない
  pruneRelays(allowed: readonly string[] | null = null): void {
    const { drops, note } = this.judgeRelays();
    const removed: string[] = [];
    let failed = "";
    for (const id of drops) {
      if (allowed !== null && !allowed.includes(id)) continue;
      try {
        rmSync(`${this.projectDir}/relays/${id}`, { recursive: true, force: true });
        removed.push(`relays/${id}`);
      } catch (e) {
        failed += ` / relays/${id} を消しきれない: ${headChars((e as Error).message, 200)}`;
      }
    }
    if (removed.length > 0) console.log(`回送の写しを消した（${removed.length} 件。${RELAY_RULE}）: ${removed.join(", ")}${failed}`);
    else if (failed !== "") console.log(`回送の写し:${failed.slice(2)}`);
    if (note !== "") console.log(`回送の写し: ${note}`);
  }

  // 片付け済みの thread の「<id>「<題名>」」の題名。thread.json が読めなければ空
  deletedTitle(id: string): string {
    try {
      return jqRawOrEmpty(jqField(readJson(`${this.deletedDir}/${id}/thread.json`), "title"));
    } catch {
      return "";
    }
  }

  deletedLabel(id: string): string {
    const title = this.deletedTitle(id);
    return title === "" ? id : `${id}「${title}」`;
  }

  deletedIds(): string[] {
    return sortedNames(this.deletedDir).filter((name) => /^t[0-9]+$/.test(name) && isDirectory(`${this.deletedDir}/${name}`));
  }

  // この project の見張り（bin/watch）が動いているか。watch.pid の PID が、この project の見張りのプロセスかを ps で確かめる
  // （見張りが止まった後に PID がほかのプロセスに使い回されることがある）
  watchRunning(): boolean {
    const pid = firstLineOf(`${this.projectDir}/watch.pid`);
    if (!/^[0-9]+$/.test(pid) || !processAlive(Number(pid))) return false;
    const ps = spawnSync("ps", ["-o", "command=", "-p", pid], { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
    return spawnFailure(ps) === null && ps.stdout.includes("/bin/watch ");
  }

  // merge queue 中の PR を、thread の prs.json に「マージされたら片付ける」印（cleanupOnMerge）つきで書く。
  // 見張りは番号で PR を見て（state が無いので終わっていない PR として扱う）、マージを確かめたら --pr-merged を呼ぶ。
  // コミットから見つけた PR は thread のブランチの PR でないこともある（統合ブランチに入った agent slot のブランチなど）ので、番号で書く
  markCleanupOnMerge(id: string, queued: Judgment["queued"]): void {
    const file = `${this.threadDir(id)}/prs.json`;
    const content = isFileOrThrow(file) ? readJson(file) : { prs: [] };
    const prs = jqField(content, "prs");
    if (!Array.isArray(prs)) throw new Error(`${file} の prs が配列ではありません`);
    for (const { repo, number } of queued) {
      const value: unknown = JSON.parse(number);
      const found = prs.find((pr) => jqField(pr, "repo") === repo && jqField(pr, "number") === value);
      if (found === undefined) prs.push({ repo, number: value, cleanupOnMerge: true });
      else (found as Record<string, unknown>).cleanupOnMerge = true;
    }
    writeJsonFile(file, content);
  }

  // --- 呼び方ごとの本体。終了コードを返す

  async listDeleted(): Promise<number> {
    const listed: string[] = [];
    const listedLines: string[] = [];
    let none = 0;
    let single = 0;
    let summarized = 0;
    for (const id of this.deletedIds()) {
      const dir = `${this.deletedDir}/${id}`;
      const reports = judgeReports(dir);
      const skip = deletedSkipOf(dir, reports);
      if (skip === "写しが無い") none++;
      else if (skip === "写しが 1 つ") single++;
      else if (skip === "summary.md がある") summarized++;
      else {
        listed.push(id);
        listedLines.push(`- ${this.deletedLabel(id)}: ${reportsText(reports)}`);
      }
    }
    console.log(`写しを減らせる片付け済みの thread（${listed.length} 件）:`);
    for (const line of listed.length === 0 ? ["- なし"] : listedLines) console.log(line);
    console.log(
      `何もしない片付け済みの thread（${none + single + summarized} 件）: 写しが無い ${none} 件、写しが 1 つ ${single} 件、summary.md がある ${summarized} 件`,
    );
    if (listed.length === 0) {
      rmSync(this.listed, { force: true });
    } else {
      writeFileSync(this.listed, `${listed.join("\n")}\n`);
      console.log("");
      console.log("まだ何も変えていません。この一覧を user に見せて承認を得てから、id を付けて呼び直してください（除外を頼まれた id は付けない）。");
    }
    return 0;
  }

  async pruneDeleted(ids: string[]): Promise<number> {
    await this.takeListed(ids);
    let failed = false;
    for (const id of ids) {
      const dir = `${this.deletedDir}/${id}`;
      if (!isDirectory(dir)) {
        this.lines.push(`- ${id}: 片付け済みの thread に見つからない`);
        failed = true;
        continue;
      }
      const label = this.deletedLabel(id);
      // 一覧を出してから、別の呼び出しが要約を作っていることがあるので、判定し直す
      const skip = deletedSkipOf(dir, judgeReports(dir));
      if (skip !== null) {
        this.lines.push(`- ${label}: 何もしなかった（${skip}）`);
        continue;
      }
      const reports = this.pruneReports(dir);
      this.lines.push(`- ${label}:${reports.result === "" ? "" : ` ${reports.result}`}`);
      if (reports.summarize !== null) await this.startSummary(dir, id, this.deletedTitle(id), reports.summarize);
    }
    await this.printLines();
    return failed ? 1 : 0;
  }

  // 見張りが、--merged で merge queue 中だった PR のマージを確かめたときに呼ぶ。渡した thread だけを --merged と同じ判定で消し、
  // 結果の行を 1 行で出す
  async prMerged(id: string): Promise<number> {
    if (!/^t[0-9]+$/.test(id) || !this.threadExists(id)) {
      console.log(`- ${id}: 見つからないか、片付け済み`);
      return 1;
    }
    if (!(await takeLock(this.lockDir, 0))) return 75;
    this.makeSummaryDir();
    const j = this.judge(id);
    const title = this.titleOf(id);
    let code = 0;
    if (j.kept) {
      this.lines.push(`- ${id}「${title}」: 残した: ${j.problems.join(" / ")}`);
      // マージの直後は、GitHub がコミットの PR（associatedPullRequests）にまだ反映していないことがある。理由がそれでありうるものだけなら試し直させる
      code = j.kinds.every((kind) => ["未マージ", "マージを gh で確かめられない", "merge queue 中"].includes(kind)) ? 3 : 1;
    } else if (j.keepIfMergeUnconfirmed()) {
      this.lines.push(`- ${id}「${title}」: 残した: ${j.problems.join(" / ")}`);
      code = 1;
    } else if (!(await this.removeAndRecord(id, title, j, j.mergedNotes.join(" / ")))) {
      code = 1;
    }
    // 見張りが知らせの 1 行に入れるので、改行を区切りに替える
    console.log((await this.finishedLines()).join("\n").replaceAll("\n", " / "));
    return code;
  }

  async merged(): Promise<number> {
    await this.takeLockOrExit();
    this.makeSummaryDir();
    const waiting: string[] = [];
    const kept = new KindGroups();
    let keptCount = 0;
    // 引き継ぎ先が残っているので残す thread。後で引き継ぎ先と一緒に消えたものは、残す thread に出さない
    const superseded: { id: string; kinds: string[] }[] = [];
    let failed = false;
    for (const id of this.threadIds()) {
      // 先に判定した引き継ぎ先と一緒に消した thread
      if (!this.threadExists(id)) continue;
      const j = this.judge(id);
      const title = this.titleOf(id);
      if (j.kept) {
        if (j.awaitsSuccessor) {
          superseded.push({ id, kinds: j.kinds });
        } else if (j.queuedOnly) {
          waiting.push(`- ${id}「${title}」: ${j.problems.join(" / ")}`);
          this.markCleanupOnMerge(id, j.queued);
        } else {
          kept.add(id, j.kinds);
          keptCount++;
        }
      } else if (j.keepIfMergeUnconfirmed()) {
        kept.add(id, j.kinds);
        keptCount++;
      } else if (!(await this.removeAndRecord(id, title, j, j.mergedNotes.join(" / ")))) {
        failed = true;
      }
    }
    for (const { id, kinds } of superseded) {
      if (this.threadExists(id)) {
        kept.add(id, kinds);
        keptCount++;
      }
    }
    // 見張りは coordinator と同じ寿命で、止まっていた間のマージも次に開いたときに拾う。いま動いていなければ、それを伝える
    const waitNote =
      waiting.length === 0
        ? ""
        : this.watchRunning()
          ? `マージされたら見張りが片付けて、結果を「${PR_TAG}」で始まる入力で送ります`
          : "見張りが動いていないので、coordinator を開き直すまで片付けません。急ぐなら、マージされた後に、もう一度 --merged で呼んでください";
    console.log(`マージを確かめた thread（${this.lines.length} 件）:`);
    await this.printLines();
    if (waiting.length > 0) {
      console.log(`merge queue の PR を待つ thread（${waiting.length} 件）: ${waitNote}`);
      for (const line of waiting) console.log(line);
    }
    printKeptKinds(keptCount, kept);
    this.pruneRelays();
    return failed ? 1 : 0;
  }

  async handoff(): Promise<number> {
    const progress = `${this.projectDir}/memory/progress.md`;
    if (!isFileOrThrow(progress)) {
      console.error(`${progress} が無いので、残す thread が分からず、何も片付けていません`);
      return 1;
    }
    await this.takeLockOrExit();
    // /clear の後の会話は前の一覧を知らないので、一覧の id で消させない
    rmSync(this.listed, { force: true });
    this.makeSummaryDir();
    const keep = new Set([...activeIdsOf(readFileSync(progress, "utf8")), ...this.reportedAfter(progress)]);
    const keptIds: string[] = [];
    const kept = new KindGroups();
    let keptCount = 0;
    const superseded: { id: string; kinds: string[] }[] = [];
    let failed = false;
    for (const id of this.threadIds()) {
      // 先に判定した引き継ぎ先と一緒に消した thread
      if (!this.threadExists(id)) continue;
      const j = this.judge(id);
      if (j.kept) {
        if (j.awaitsSuccessor) {
          superseded.push({ id, kinds: j.kinds });
        } else {
          kept.add(id, j.kinds);
          keptCount++;
        }
      } else if (keep.has(id)) {
        keptIds.push(id);
      } else if (!(await this.removeAndRecord(id, this.titleOf(id), j))) {
        failed = true;
      }
    }
    for (const { id, kinds } of superseded) {
      if (this.threadExists(id)) {
        kept.add(id, kinds);
        keptCount++;
      }
    }
    // 結果は /clear の後の最初の入力に添えるので、要約の結果は行に足さず、要約できなかった thread だけを最後に出す
    await Promise.all(this.pending.map(({ result }) => result));
    const unsummarized = this.pending.filter(({ dir }) => !nonEmptyFile(`${dir}/summary.md`)).map(({ dir }) => basename(dir));
    console.log(
      `引き継ぎで片付けた thread（${this.removedIds.length} 件。report.md などは threads/.deleted/<id> に残っています）: ${this.removedIds.join("・") || "なし"}`,
    );
    if (keptIds.length > 0) {
      console.log(`消せるが、progress の「動いている thread」にあるか、progress の後に報告したので残した thread（${keptIds.length} 件）: ${keptIds.join("・")}`);
    }
    if (keptCount > 0) console.log(`消せないので残した thread（${keptCount} 件）: ${kept.text()}`);
    // 片付けられなかった thread・報告の写しを消しきれなかった thread・引き継ぎ先と一緒に消さずに残した引き継ぎ元
    const left = this.lines.filter((_, i) => !this.removedCleanly.has(i));
    if (left.length > 0) {
      console.log("片付けの途中で残したもの（threads/ か threads/.deleted/ に残っています。理由を user に 1 行で伝えてください）:");
      for (const line of left) console.log(line);
    }
    if (unsummarized.length > 0) {
      console.log(`報告の写しを要約できなかった thread（写しは消さずに残しています。対応は要りません）: ${unsummarized.join("・")}`);
    }
    this.pruneRelays();
    return failed ? 1 : 0;
  }

  // progress より後に status.json を書いた thread の名前。更新時刻をナノ秒で比べ、等しいものは入れない（find -newer と同じ）
  reportedAfter(progress: string): string[] {
    const since = statSync(progress, { bigint: true }).mtimeNs;
    const threads = `${this.projectDir}/threads`;
    if (!isDirectory(threads)) return [];
    return readdirSync(threads).filter((name) => {
      try {
        return statSync(`${threads}/${name}/status.json`, { bigint: true }).mtimeNs > since;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return false;
        throw e;
      }
    });
  }

  async discard(ids: string[]): Promise<number> {
    const listedShas = await this.takeListed(ids);
    let failed = false;
    for (const [n, id] of ids.entries()) {
      if (!this.threadExists(id)) {
        this.lines.push(`- ${id}: 見つからないか、片付け済み`);
        failed = true;
        continue;
      }
      const j = this.judge(id, true);
      const title = this.titleOf(id);
      if (j.kept) {
        this.lines.push(`- ${id}「${title}」: 残した: ${j.problems.join(" / ")}`);
        failed = true;
      } else if (j.unpushedShas !== listedShas[n]) {
        this.lines.push(
          `- ${id}「${title}」: 残した: 一覧を出した後に worktree の先頭のコミットが変わった（一覧: ${listedShas[n]}、いま: ${j.unpushedShas}）。id を付けずに呼んで一覧を出し直し、user の承認を得てから呼び直してください`,
        );
        failed = true;
      } else if (!(await this.removeAndRecord(id, title, j, j.discardNotes))) {
        failed = true;
      }
    }
    await this.printLines();
    return failed ? 1 : 0;
  }

  list(verbose: boolean): number {
    const deletable: string[] = [];
    const deletableLines: string[] = [];
    const keptLines: string[] = [];
    const kept = new KindGroups();
    // 捨てると失うコミットがある thread。残す thread にも数え、捨てるかを user が選べるように別の欄にも出す
    const discardLines: string[] = [];
    // 一覧の記録に残す「discard <id> <先頭の SHA>...」
    const discardEntries: string[] = [];
    for (const id of this.threadIds()) {
      const j = this.judge(id);
      if (!j.kept) {
        deletable.push(id);
        if (verbose) {
          const terminal = j.terminalState === "live" ? ` / terminal ${j.terminal} を終わらせる` : "";
          deletableLines.push(`- ${id}「${this.titleOf(id)}」: ${j.actions.join(" / ")}${terminal}`);
        } else {
          deletableLines.push(`- ${id}「${this.titleOf(id)}」${j.notes.length === 0 ? "" : `: ${j.notes.join(" / ")}`}`);
        }
      } else {
        keptLines.push(`- ${id}「${this.titleOf(id)}」: ${j.problems.join(" / ")}`);
        kept.add(id, j.kinds);
        if (j.unpushedOnly) {
          discardLines.push(`- ${id}「${this.titleOf(id)}」: ${j.unpushedText()}`);
          discardEntries.push(`discard ${id} ${j.unpushedShas}`);
        }
      }
    }
    console.log(`消せる thread（${deletable.length} 件）:`);
    for (const line of deletable.length === 0 ? ["- なし"] : deletableLines) console.log(line);
    if (verbose) {
      console.log(`残す thread（${keptLines.length} 件）:`);
      for (const line of keptLines.length === 0 ? ["- なし"] : keptLines) console.log(line);
    } else {
      printKeptKinds(keptLines.length, kept);
    }
    const relayEntries: string[] = [];
    if (deletable.length > 0) {
      // 回送の写しは thread を消す回にだけ消すので、消せる thread があるときだけ出す。消す回は、ここに載せた写しだけを消す
      const relays = this.judgeRelays(deletable);
      relayEntries.push(...relays.drops.map((id) => `relays/${id}`));
      if (relays.drops.length > 0) console.log(`一緒に消す回送の写し（${relays.drops.length} 件。${RELAY_RULE}）: ${relayEntries.join(", ")}`);
      if (relays.note !== "") console.log(`回送の写し: ${relays.note}`);
    }
    if (discardLines.length > 0) {
      console.log(`捨てると失うコミットがある thread（${discardLines.length} 件。残す理由が、未マージで push していないコミットがある worktree だけ）:`);
      for (const line of discardLines) console.log(line);
    }
    if (deletable.length === 0 && discardLines.length === 0) {
      rmSync(this.listed, { force: true });
    } else {
      writeFileSync(this.listed, `${[...deletable, ...relayEntries, ...discardEntries].join("\n")}\n`);
      console.log("");
      if (deletable.length > 0) {
        console.log("まだ何も消していません。この一覧を user に見せて承認を得てから、消す id を付けて呼び直してください（除外を頼まれた id は付けない）。");
      } else {
        console.log("まだ何も消していません。");
      }
      if (discardLines.length > 0) {
        console.log(
          "「捨てると失うコミットがある thread」は、id を付けて呼んでも消えません。push していないコミットを失うので、user に見せて捨ててよいと承認された id だけを、--discard-unmerged <id>... で呼んでください。",
        );
      }
    }
    return 0;
  }

  async remove(ids: string[]): Promise<number> {
    // 一覧に載せた回送の写し。takeListed が一覧を消す前に読む
    const listedRelays = isFileOrThrow(this.listed)
      ? readFileSync(this.listed, "utf8")
          .split("\n")
          .filter((entry) => entry.startsWith("relays/"))
          .map((entry) => entry.slice("relays/".length))
      : [];
    await this.takeListed(ids);
    let failed = false;
    for (const id of ids) {
      if (!this.threadExists(id)) {
        this.lines.push(`- ${id}: 見つからないか、片付け済み`);
        failed = true;
        continue;
      }
      // 一覧を出してから状況が変わっていることがある（追加の依頼で動き出した・コミットが増えた）ので、消す直前に判定し直す
      const j = this.judge(id);
      const title = this.titleOf(id);
      if (j.kept) {
        this.lines.push(`- ${id}「${title}」: 残した: ${j.problems.join(" / ")}`);
        failed = true;
      } else if (!(await this.removeAndRecord(id, title, j))) {
        failed = true;
      }
    }
    await this.printLines();
    if (listedRelays.length > 0) this.pruneRelays(listedRelays);
    return failed ? 1 : 0;
  }
}

// 残す thread の短い一覧を出す。理由の全文と題名は --verbose の一覧で見られることを添える
function printKeptKinds(count: number, kept: KindGroups): void {
  if (count === 0) {
    console.log("残す thread（0 件）");
    return;
  }
  console.log(`残す thread（${count} 件）: ${kept.text()}`);
  console.log("（残す thread の題名と理由の全文は、id を付けずに --verbose を付けて呼ぶと出ます。何も消しません）");
}

// progress の「動いている thread」の節（見出しの行から次の「## 」の見出しの前まで）に出てくる id。t と数字だけの語にし、
// terminal の t5b などを拾わない
function activeIdsOf(progress: string): string[] {
  let on = false;
  const ids: string[] = [];
  for (const line of progress.split("\n")) {
    if (line.startsWith("## ")) on = /^## 動いている thread[ \t\r\v\f]*$/.test(line);
    if (on) ids.push(...line.split(/[^A-Za-z0-9_]+/).filter((word) => /^t[0-9]+$/.test(word)));
  }
  return ids;
}

// 残った写しから haiku に summary.md を書かせ、書けたことを確かめてから最後の写しのほかを消す。結果の説明を 1 行で返す。
// 失敗したら写しは消さない。claude の stdin と stdout は一時フォルダのファイルにつなぐ（判定の spawnSync でイベントループが
// 止まっている間も、大きな入出力でパイプが詰まらないように）
async function summarizeThread(dir: string, id: string, title: string, files: string[], index: number): Promise<string> {
  if (summaryDir === null) throw new Error("要約の一時フォルダを作る前に要約を起こそうとしました");
  const last = files[files.length - 1];
  let input = `thread ${id}「${title}」を片付ける前に、次のファイルを要約してください。`;
  if (isFileOrThrow(`${dir}/brief.md`)) input += `\n\n<file name="brief.md">\n${readText(`${dir}/brief.md`)}\n</file>`;
  for (const file of files) input += `\n\n<file name="reports/${basename(file)}">\n${readText(file)}\n</file>`;
  const names = files.map((file) => basename(file)).join("、");
  const inputPath = join(summaryDir, `${index}.in`);
  const outputPath = join(summaryDir, `${index}.out`);
  writeFileSync(inputPath, `${input}\n`);
  const inputFd = openSync(inputPath, "r");
  const outputFd = openSync(outputPath, "w");
  const started = Date.now();
  let child: ReturnType<typeof spawn>;
  try {
    // ツールを持たせず、user の設定（hook など）と MCP とスキルを読まない。system prompt を差し替えるので、入力はほぼ写しだけになる
    child = spawn(
      "perl",
      [
        "-e",
        ALARM_SCRIPT,
        String(SUMMARY_TIMEOUT),
        "claude",
        "-p",
        "--model",
        SUMMARY_MODEL,
        "--output-format",
        "json",
        "--system-prompt",
        SUMMARY_PROMPT,
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--max-budget-usd",
        SUMMARY_BUDGET,
      ],
      { cwd: dir, stdio: [inputFd, outputFd, "inherit"] },
    );
  } finally {
    closeSync(inputFd);
    closeSync(outputFd);
  }
  const ran = await new Promise<number>((resolveRan, rejectRan) => {
    child.on("error", rejectRan);
    child.on("close", (code, signal) => resolveRan(code ?? 128 + (signal === null ? 0 : constants.signals[signal])));
  });
  // 終わった時刻は、claude が出力のファイルに最後に書いた時刻で取る。close を受けるのは、後の thread の判定の spawnSync が
  // 終わってからなので、受けた時刻で測ると、その判定の時間まで足される
  const elapsed = Math.max(0, Math.floor((statSync(outputPath).mtimeMs - started) / 1000));
  if (ran === TIMED_OUT) return `要約を作れなかった（${SUMMARY_TIMEOUT} 秒で打ち切った）ので、報告の写しは残した`;
  const output = readFileSync(outputPath, "utf8").replace(/\n+$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    parsed = null;
  }
  if (!isObject(parsed)) return `要約を作れなかった（claude -p が exit ${ran}: ${headChars(output, 200)}）ので、報告の写しは残した`;
  if (ran !== 0 || parsed.is_error === true) {
    const subtype = jqTruthy(parsed.subtype) ? jqRaw(parsed.subtype) : `exit ${ran}`;
    const reason = headChars(jqTruthy(parsed.result) ? jqRaw(parsed.result) : "", 200).replace(/\n+$/, "");
    return `要約を作れなかった（claude -p が ${subtype.replace(/\n+$/, "")}: ${reason}）ので、報告の写しは残した`;
  }
  const result = typeof parsed.result === "string" ? parsed.result.replace(/\n+$/, "") : "";
  if (isBlank(result)) return "要約を作れなかった（claude -p の出力が空）ので、報告の写しは残した";
  const cost = typeof parsed.total_cost_usd === "number" ? `$${Math.round(parsed.total_cost_usd * 1000) / 1000}` : "費用は不明";
  const at = new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
  // 書き終えてから置き換え、置き換えたファイルが空でないことを確かめるまで写しを消さない
  const summary = `${dir}/summary.md`;
  try {
    writeFileSync(
      `${summary}.tmp`,
      `# ${id}「${title}」の要約\n\n${at} に bin/cleanup が ${SUMMARY_MODEL} で、brief.md と報告の写し ${files.length} つ（${names}）から作った（${elapsed} 秒、${cost}）。最後の写し（reports/${basename(last)}）のほかの写しは、この要約を書いた後に消した。\n\n${result}\n`,
    );
    renameSync(`${summary}.tmp`, summary);
  } catch (e) {
    console.error(`cleanup: ${(e as Error).message}`);
    rmSync(`${summary}.tmp`, { force: true });
    return "要約を summary.md に書けなかったので、報告の写しは残した";
  }
  if (!nonEmptyFile(summary)) return "要約を summary.md に書けなかったので、報告の写しは残した";
  try {
    for (const file of files.slice(0, -1)) rmSync(file, { force: true });
  } catch (e) {
    return `summary.md を作ったが、途中の報告の写しを消しきれない: ${headChars((e as Error).message, 200)}`;
  }
  return `summary.md を作り（${elapsed} 秒、${cost}）、途中の報告の写し ${files.length - 1} つを消した`;
}

async function main(args: string[]): Promise<number> {
  if (args.length < 1 || !isFileOrThrow(`${args[0]}/project.json`)) usage(USAGE);
  const projectDir = resolve(args[0]);
  let rest = args.slice(1);
  let mode: "ids" | "verbose" | "handoff" | "deleted" | "merged" | "pr-merged" | "discard" = "ids";
  switch (rest[0]) {
    case "--discard-unmerged":
      if (rest.length < 2) usage(USAGE);
      mode = "discard";
      break;
    case "--verbose":
      if (rest.length !== 1) usage(USAGE);
      mode = "verbose";
      break;
    case "--handoff":
      if (rest.length !== 1) usage(USAGE);
      mode = "handoff";
      break;
    case "--deleted":
      mode = "deleted";
      break;
    case "--merged":
      if (rest.length !== 1) usage(USAGE);
      mode = "merged";
      break;
    case "--pr-merged":
      if (rest.length !== 2) usage(USAGE);
      mode = "pr-merged";
      break;
  }
  if (mode !== "ids") rest = rest.slice(1);
  // project が Claude の設定フォルダを持つなら、会話の記録などをそこで引き、子の claude も同じアカウントで動かす
  useClaudeConfigOf(projectDir);
  // 起動の直後に 1 回だけ読む。止める直前に読み直すと、起動の後に project.json が書き換えられたとき、worktree を消した後に
  // 投げて終わる経路ができるため。project.json は上の useClaudeConfigOf が先に読み、読めなければそこで終わっている
  const coordinatorTerminal = jqRawOrEmpty(jqField(readProjectConfig(`${projectDir}/project.json`).coordinator, "terminal"));
  // 終わるとき（成功・失敗・シグナル）に、要約の一時フォルダと、取った lock を消す。process.exit も exit を通る
  process.on("exit", () => {
    if (summaryDir !== null) rmSync(summaryDir, { recursive: true, force: true });
    if (heldLock !== null) rmSync(heldLock, { recursive: true, force: true });
  });
  // シグナルで止められたら、後始末をしてシェルと同じく 128 + シグナルの番号で終わる
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => process.exit(128 + constants.signals[signal]));
  }
  const cleanup = new Cleanup(projectDir, mode === "deleted", mode === "discard", coordinatorTerminal);
  switch (mode) {
    case "deleted":
      return rest.length === 0 ? cleanup.listDeleted() : cleanup.pruneDeleted(rest);
    case "pr-merged":
      return cleanup.prMerged(rest[0]);
    case "merged":
      return cleanup.merged();
    case "handoff":
      return cleanup.handoff();
    case "discard":
      return cleanup.discard(rest);
    case "verbose":
      return cleanup.list(true);
    case "ids":
      return rest.length === 0 ? cleanup.list(false) : cleanup.remove(rest);
  }
}

try {
  // process.exit で終えると、pipe に書きかけの stdout を捨てることがあるので、終了コードだけを決めて自然に終える
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(`cleanup: ${(e as Error).message}`);
  process.exit(1);
}
