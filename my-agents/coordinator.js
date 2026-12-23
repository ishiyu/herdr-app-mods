// coordinator（project-threads の bin/open が起動した claude）の行に出す、project の thread の状態ごとの数。
// herdr に依存させず、node のテストから読めるようにしてある。
// my-agents が project-threads について知るのは、project のフォルダの project.json と pj（pj ls --json）だけにする。
// thread のファイルの置き場所と名前、タブの判定は pj の側にあり、project-threads の側で変えても my-agents を直さずに済む

// pj ls --json の形の版。pj は項目を消す・意味を変えるときだけ上げる
const VERSION = 1;

const parentOf = (path) => path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";

// agent（`address`）の動いている子の terminal の作業フォルダ（並べて重複を除いたもの）。coordinator の project はここから探す。
// 子は hc run --cwd で起動され（thread は project のフォルダの下、報告の遅れの見張りは project のフォルダ）、作業フォルダが変わらない。
// coordinator 自身の terminal の cwd は、bin/open を打ったシェルの場所が残っていて別の project を指すことがある（2026-11-19 の実測）ので使わない。
// ほかのマシンの agent（`vps/t7`）は、project.json と pj がそのマシンにあってこの mod から読めないので数えない（null）
export function childCwdsOf(address, all) {
  if (address.includes("/")) return null;
  const cwds = all.filter((k) => k.parent === address && k.state === "live" && k.cwd).map((k) => k.cwd.replace(/\/+$/, ""));
  return [...new Set(cwds)].sort();
}

// project.json を探すフォルダ: 子の作業フォルダ・1 つ上・2 つ上（thread の作業フォルダは project のフォルダの 2 つ下、見張りは project のフォルダ）
export function projectFoldersOf(cwds) {
  const folders = [];
  for (const cwd of cwds) {
    const up = parentOf(cwd);
    folders.push(cwd, up, parentOf(up));
  }
  return [...new Set(folders)];
}

// configs: projectFoldersOf の順に、各フォルダの project.json の中身（無ければ null）。
// coordinator.terminal が `address` の project.json のフォルダを、その coordinator の project とする。合うものが無ければ null。
// bin は coordinator.bin（bin/open が書く、pj のあるフォルダ）。書かれていなければ null
// JSON として読めない project.json は、誰の project か分からないので合わないものとして扱う（ふつうの agent の子の作業フォルダの上にも、
// 別の道具の project.json がありうる）
export function coordinatorProjectOf(address, configs) {
  for (const { folder, text } of configs) {
    if (text === null) continue;
    let config;
    try {
      config = JSON.parse(text);
    } catch {
      continue;
    }
    if (config?.coordinator?.terminal !== address) continue;
    const bin = config.coordinator.bin;
    return { folder, bin: typeof bin === "string" && bin !== "" ? bin : null };
  }
  return null;
}

// `pj ls <project> --json` の実行の結果（exec の { code, stdout, stderr }）を読む。
// 読めれば { listing: { tabs: [[タブの名前, 数], ...]（JSON の鍵の順）, watch, terminals } }、読めなければ { error: 理由 }。
// 理由は行の「?」の hover に出す（数を 0 と見せない）
export function listingOf({ code, stdout, stderr }) {
  if (code !== 0) return { error: `pj ls が終了コード ${code} で終わりました: ${stderr.trim()}` };
  let data;
  try {
    data = JSON.parse(stdout);
  } catch (e) {
    return { error: `pj ls の出力を JSON として読めません: ${e.message}` };
  }
  if (data?.version !== VERSION) return { error: `pj ls の出力の version が ${JSON.stringify(data?.version)} です（読めるのは ${VERSION}）` };
  const tabs = data.tabs !== null && typeof data.tabs === "object" ? Object.entries(data.tabs) : [];
  if (tabs.length === 0 || !tabs.every(([, n]) => Number.isInteger(n))) return { error: "pj ls の出力に tabs（タブごとの数）がありません" };
  // watch は後から足した項目なので、足す前の bin/ の pj は version 1 のまま出さない
  if (typeof data.watch !== "string" || !data.watch.startsWith("/")) return { error: "pj ls の出力に watch（監視するフォルダ）がありません。coordinator の bin/ が古い版です" };
  if (!Array.isArray(data.threads)) return { error: "pj ls の出力に threads がありません" };
  return { listing: { tabs, watch: data.watch.replace(/\/+$/, ""), terminals: data.threads.map((x) => x?.terminal).filter((x) => typeof x === "string") } };
}

// 行に出す形（0 の項目も 0 で出す）と、hover で出す各数の意味。tabs は listingOf の tabs
export const countsLabel = (tabs) => tabs.map(([, n]) => n).join("/");
export const countsTip = (tabs) => tabs.map(([tab, n]) => `${tab} ${n}`).join(" / ");

const under = (watch, terminal) => (terminal.cwd ?? "").startsWith(`${watch}/`);

// watch の下で動く terminal の増減・状態と、報告の印の写しのラベルの時刻（report.at）をまとめた文字列。変わったら pj ls を読み直す。
// thread のフォルダの監視が止まると、terminal の状態を変えない報告（返事だけのターンの後に付け直す done など）が数に出ないので、
// ラベルの変化でも読み直す。ラベルはきっかけにだけ使い、数は pj ls の tabs で決める
export function signatureOf(watch, all) {
  return JSON.stringify(
    all.filter((x) => under(watch, x)).map((x) => [x.address, x.state, x.status ?? null, x.labels?.["report.at"] ?? null]),
  );
}

// watch の下で動いている terminal のうち、pj ls の threads にまだ出ていないもの。bin/start は terminal が状態を報告するのを
// 待ってから thread の記録を書くので、その報告をきっかけに読み直すと記録が間に合わない。その後に terminal の変化が無い
// （作業が続いて報告もしない）と signatureOf だけでは読み直すきっかけが来ず、数に入らないままになる
export function unlistedTerminalsOf(listing, all) {
  const known = new Set(listing.terminals);
  return all.filter((x) => x.state === "live" && under(listing.watch, x) && !known.has(x.address)).map((x) => x.address);
}
