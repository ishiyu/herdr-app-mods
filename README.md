# herdr-app-mods

[Herdr](https://herdr.dev) の Mac アプリ向けの mod。1 フォルダが 1 mod。

| mod | 内容 |
|---|---|
| [right-sidebar](right-sidebar/) | 上のタブバーの `+` の右に置く、右サイドバーのパネルを切り替えるボタン（Issues/PRs / .local）。押すとそのパネルを表に出して右サイドバーを開き、表に出ているパネルのボタンをもう一度押すと閉じる。右サイドバー宛ての命令（`herdr-app do right-sidebar.<命令>`）もこの mod が受け、行き先のパネルを表に出してから渡す（mod 宛ての命令は表に出ている mod にしか届かないため）。右サイドバーが閉じていれば開く。命令は `open-<番号>`（PR か issue かは自動で見分ける）/ `chart-<名前>` / `chart-latest`（一番新しいグラフ。そのため `latest.json` は名前では開けない）/ `diagram-<名前>` / `diagram-latest`（一番新しい図。`latest.mmd` は名前では開けない）/ `expand`（.local パネルの Diagrams タブで開いている図の詳細を、expand ⤢ と同じ dialog で開く。図の詳細を開いていない・読み込み中・読めていないときは開かず、理由を通知に出す）/ `back`（表に出ているパネルの詳細から一覧へ戻る）/ `tab-issue` / `tab-pr` / `tab-local` / `tab-chart` / `tab-diagram`。herdr-app-config の `my-layout` から使う。layout には id が `right-sidebar` の stack と、その子として id が `right-sidebar-github` / `right-sidebar-local` の block（同名の mod を載せる）が要る |
| [right-sidebar-github](right-sidebar-github/) | フォーカス中の terminal がいる repo の open issue と open PR（CI の集計・draft・レビュー状態）を Issues / PRs のタブで並べるパネル（初期表示は Issues）。一覧の上の検索バーに入れた語で repo 全体（closed / merged も含む）を `gh` で検索し、結果に一覧を置き換える。検索語は GitHub の検索クエリ（`is:closed` `label:` `author:` など）で書ける。初期表示は検索バーに Issues なら `is:open assignee:@me -has:parent-issue`、PRs なら `is:open author:@me` を入れた状態で、空にすると open なもの全件を出す。mine ボタンを押すと検索バーをこの条件に置き換えて検索し直す。行をクリックすると詳細（issue: ラベル・担当者・サブイシューの一覧（完了数 / 総数つき。行をクリックするとそのサブイシューを開き、back で親 issue へ戻る）・Markdown で描いた本文、PR: レビュー・checks・本文）を開く。検索欄に `#1234` のように番号だけを入れて Enter を押すと、その詳細を開く（PR か issue かは自動で見分ける）。`tab-issue` 命令は検索欄を全選択してフォーカスし、Enter で元の terminal へ戻す。一覧は自動では取り直さず、↻ ボタンを押したときだけ取り直す（初めて表示する repo だけは開いた時点で取得する）。`gh` CLI を実行する |
| [right-sidebar-ci](right-sidebar-ci/) | フォーカス中の terminal がいる repo の、現在ブランチの Actions run を並べるパネル。行をクリックすると詳細（job と失敗した step）を開く。取り直しは ↻ ボタンだけ。`gh` CLI を実行する。いまは `right-sidebar` のボタンと herdr-app-config の `my-layout` から外していて表示されない（戻すには `right-sidebar/main.js` の `PANELS` と `route` に `ci` を、layout の `right-sidebar` の stack に子を足す） |
| [right-sidebar-local](right-sidebar-local/) | フォーカス中の terminal がいる repo の `.local` 配下の Markdown（更新の新しい順に 20 件）と `.local/charts` 配下のグラフ定義（JSON）と `.local/diagrams` 配下の Mermaid の図（`.mmd`）を Docs / Charts / Diagrams のタブで並べるパネル。Docs の検索バーは `.local` 配下の全 Markdown をパスで絞り込む（空白区切りの語をすべて含むもの）。`.deleted` という名前のフォルダ（project-threads が片付けた thread を移す `threads/.deleted/`）の下は、Docs / Charts / Diagrams のどれも探さない。行をクリックすると、Markdown で描いた本文かグラフを開く。Charts は `.local/charts/<名前>.json` に `{"type": "line" | "bar", "title": "…", "unit": "…", "labels": [...], "values": [...]}` を書くと、line は折れ線（last / max / min つき）、bar は横棒で描く（1 グラフ 1 系列）。定義が不正なら、どこが悪いかを詳細に出す。Diagrams は `.local/diagrams/<名前>.mmd` を同梱の [pele](https://github.com/obsidianmd/pele)（MIT）で SVG にし、パネルの幅に収まるよう組み直して描く（収まらない図は横にもスクロールする）。色はテーマに合わせる。構文エラーは行・列と該当箇所を出す。詳細の expand ⤢ で、window の大半を使う dialog に大きく描き直す（− / + で 50〜300% に拡大縮小、縦横にスクロール、close ✕ か Esc で閉じる）。描いた SVG は `~/.config/herdr-app/data/right-sidebar-local/diagrams/<中身のハッシュ>.svg` に書き出して表示し、新しいものから 50 個だけ残す。pele は `package.json` で版を固定して pnpm で入れ、`pnpm install` の postinstall（`pnpm run vendor`）が `node_modules` から mod の中へ `pele.js` と `pele.LICENSE` を写す（Herdr は mod の中でも `node_modules` の bare specifier を解決できないため。写しは git に入れない）。テストは `pnpm -C right-sidebar-local test`（写しが無い・`node_modules` の版と違うときも落ちる）。手元のマシンの `.local` は変更を監視して即時に一覧を更新し、別マシンの `.local` は ↻ ボタンと herdr のタブを移ったときに読み直す |
| [my-agents](my-agents/) | 同梱の `agents` mod（サイドバーの Agents 欄）を `mod.clone` で複製し、`spaces` mod の機能を取り込んで Spaces 欄と Agents 欄を 1 つのツリーにしたもの。space の行の下に、agent ごとの行（agent のアイコン＋pane 名）と、agent のいないタブの行（プログラムのアイコン＋タブ名）をタブ順に並べる。space の行はクリックで切り替え、ドラッグで並べ替え、右クリックでメニュー、シェブロンで折りたたむ。ブランチと ahead/behind の表示、worktree の space を親 repo の下に置く動きは `spaces` と同じ。ピン留めした agent は一番上の Pinned に移る。agent の行の下には、その agent が `hc run` で起動した子の行を並べる。子の行は agent のアイコンか行の右のシェブロンで畳める。畳んでいても Needs you（許可待ちか error）の子は行に出し、Needs you でなくなると畳みに戻る。畳んだシェブロンの横の数は、まだ隠れている子の数で、その中でいちばん急ぐ状態の色で出す。project-threads の coordinator の行（動いている子の terminal の作業フォルダか、その 1 つ上・2 つ上のフォルダの `project.json` の `coordinator.terminal` がその agent のもの）は、子の数の代わりに、その project の thread を一覧のタブ（要対応・作業中・待ち・対応完了）ごとに数えた数を `0/0/0/6` の形で出し、hover で各数の意味を出す。この数の色は、隠れている子のいちばん急ぐ状態の色に加え、要対応が 1 以上なら blocked の色（赤）まで上げる（coordinator が `bin/ask` で立てた質問だけの行は terminal を持たず子にいないので、子の状態だけでは要対応が色に出ない）。数は `project.json` の `coordinator.bin` にある `pj` の `pj ls <project のフォルダ> --json` の `tabs` を、鍵の順にそのまま出す（my-agents の側で数え直さないので、一覧のタブの件数と同じになる）。`pj ls` の `watch` のフォルダの変化と、その下の terminal の変化で読み直す。`pj` が無い・失敗した・出力を読めないときは、数の代わりに「?」を出し、hover に理由を出す。project-threads の thread が needs-you か blocked を報告して手が空いている子（一覧の要対応）は、行の右に blocked の色の点を出し、畳みの数では作業中の黄より先にその色にする。Needs you ではないので、畳みには隠れ、通知もしない。子の行の名前は、terminal の名前・テンプレート名が無ければ、program が出した terminal の題名（project-threads の thread なら `<project>/<id> <題名>`）を使う。題名の行頭の `<語>/` は、その語が親の agent の行の名前に 1 語として出ているとき（親が `project:pj-mod` で題名が `pj-mod/t009 …`）は落とす。全文は hover で出す。claude の行（agent の行と子の行）は、左のアイコンの横に prompt cache が cold になるまでの残りを丸で出す。cold の時刻は「claude が working を抜けた時刻 + 1 時間」で推定し（working を抜けた時刻は、mod が動いている間なら hc の `turn` が増えたのを見た時刻、mod が動く前に抜けていた claude なら `hc get` の `status_ms`。mod の `terminals()` の `status_ms` は app の起動時の値のまま更新されないので使わない）、残り 45 分超は ●、30 分超は ◕、15 分超は ◑、0 分超は ◔、cold は ◯、working 中は ●。時刻がまだ分からない行（`hc get` の答え待ちか失敗）は ? で、hover に残りの分と時刻の出どころ（失敗ならその理由）を出す。claude でない行と、まだ要求していない claude は、丸を出さず幅だけ空ける。狭めた sidebar では出さない。`spaces` にあるマシン別の見出しと再接続は持たない。herdr-app-config の `my-layout` から使う。テストは `node --test my-agents/tests/label.test.mjs my-agents/tests/kids.test.mjs my-agents/tests/cache.test.mjs my-agents/tests/coordinator.test.mjs` |
| [permission-notify](permission-notify/) | agent が許可待ち（Herdr の「Needs you」）になったら macOS の通知を出す。対象は `my-agents` の一覧と同じ（pane を持つ agent は `agents()` の `blocked`、一覧の agent の子孫で pane を持たない terminal は `blocked` か `error`）。Needs you でなかった agent が Needs you になったときに 1 回だけ出す。mod が最初に見た状態と、途中で初めて見えた agent は覚えるだけにする（herdr-app の起動や読み直しで一斉に鳴らさない）。Herdr の window が前面でその terminal にフォーカスがあるときは出さない。通知は `terminal-notifier` で出し、音は付けない（herdr-app 本体の音と toast はそのまま）。押すと Herdr が前に出て、pane を持つ agent はその pane へ移り（`pane.focus`）、pane を持たない子は親の agent の pane へ移ってから重ねて開く（`terminal.peek`）。`terminal-notifier` や `herdr-app` が見つからなければ、herdr-app の画面内の通知で知らせる。画面には何も描かないので、layout に小さな block として置く（herdr-app-config の `my-layout` はタブ行の右端に幅 1px で置く）。`brew install terminal-notifier` が要る。`permission-notify.close-tab` 命令（herdr-app-config の `keys.json` が my-layout の ⌘W に割り当てる）も受ける。フォーカス中のタブの terminal が全部、親が動いている子（peek の keep などでタブにした `hc run` の子。project-threads の thread など）なら、閉じずに親の下へ戻す（`terminal.park`。pane の右クリックメニューの「Send back to <親>」と同じ）。herdr-app ではタブを閉じると中の terminal が終わり、thread が止まるため。子でない terminal を含むタブ・terminal の無いタブは、これまでの ⌘W と同じく閉じる（`tab.close`）。mod 宛ての命令は表に出ている写しにしか届かないので、⌘B で隠せる sidebar の `my-agents` ではなく、隠れないタブ行のこの mod で受ける。テストは `node --test permission-notify/tests/notice.test.mjs permission-notify/tests/close-tab.test.mjs` |
| [project-threads](project-threads/) | 1 つの依頼を複数の Claude Code に分けて進めるための一式（mod とスクリプトと prompt）。repo の `.local/hc-projects/<name>/` を 1 つの project とし、user と話す coordinator（対話の claude）が、作業を thread（herdr-core の別の terminal で動く claude）に任せる。Claude Code の mod には依存せず、起動と連絡は `hc` だけで行う。Claude Code の plugin は、`/pj-threads:clear`・`/pj-threads:exit`・`/pj-threads:umbrella`・`/pj-threads:overview`・`/pj-threads:relay`・`/pj-threads:merged`・`/pj-threads:dashboard-thread-count` のための command 7 つだけの小さなもの（雛形は `project-threads/prompts/commands/`）で、`open` が project ごとに展開して `--plugin-dir` で coordinator に読ませる（下の「project-threads の coordinator の command」）。Artifact ツールを遅延ロード（名前だけ載せ、使うときに `ToolSearch` で定義を読み込む）にする Claude Code の plugin（`project-threads/defer-artifact/`。hooks module の `tool.describe` で `isDeferred` を返す）も同梱し、coordinator と thread の起動に `--plugin-dir` で渡す。置き方は会話を始めたときに決まるので、再開した会話は始めたときのまま。mod は thread の一覧を pane に出す。thread の記録（`threads/<id>/thread.json`・`status.json`）と terminal の状態を合わせ、要対応（許可待ち・エラー・あなた待ち・行き詰まり）/ 作業中 / 待ち（待機中・未報告）/ 対応完了（報告済み・停止）のタブに分け、タブには thread の数を添える（開いたときは要対応を選ぶ）。タブの文字は theme の色で塗り分ける（要対応 `blocked`、作業中と待ち `working`、対応完了 `ansi2`）。選んだタブの thread を見出しごとに、id・題名・モデル・最後の報告の時点の context の大きさ（例 `150k`）・最新の報告の要約を並べる。行を押すと、あなた待ち・行き詰まりと止まった thread は pane の中で質問か最後の報告を開き（下の「project-threads の質問」）、ほかの thread は画面を重ねて開く（`terminal.peek`）。行の上のボタンで、押して開かない側（画面か詳細）を開く・タブに出す・停止する。一覧は thread の起動と報告のたびに描き直す。使うときは herdr-app の terminal で、repo の中から `project-threads/bin/open <name>` を呼ぶ（`alias hc-pj=<この repo>/project-threads/bin/open` を勧める。`--new` で前回の会話を引き継がない）。project のフォルダを作り、右に一覧の pane を開き、その terminal で coordinator を起動する。coordinator は `bin/start`（thread の起動。会話の記録で最初のメッセージの後に API への送信が書かれたことを確かめる。API に送る前に取り消されて brief が入力欄に戻ったら、入力欄が brief であることを確かめて Enter で 2 回まで送り直し、それでも始まらなければ terminal を終わらせて失敗する。`bin/message` の再開も同じ。terminal には会話の id のラベル `thread.session` を付け、`hc run` が失敗を返しても作られていた terminal はそれで探して止める。起動できなかった thread のフォルダは `threads/.deleted/` へ移し、id を使い直さない）と `bin/message`（追加の依頼。止まった thread は同じ会話を再開してから送る。記録の terminal の状態を hc から読めないときと、同じ会話の claude がほかの terminal で動いているときは再開しない。prompt cache が切れた大きな thread は再開せず、新しい thread で続ける。下の「project-threads のキャッシュ切れの引き継ぎ」）と `bin/cleanup`（終わった thread の片付け。id を付けずに呼ぶと消せる / 残す thread の一覧を理由つきで出すだけで、一覧に載った id を付けて呼ぶと消す直前に判定し直して消す。一覧と結果は、coordinator の会話の context に積もらないよう短く出す。消せる thread には題名と、どの thread にも決まって行うこと（terminal と一時フォルダを消す、報告の写しを減らす）のほかだけを添え、残す thread は理由の種類ごとに id を並べる。`--verbose` を付けた一覧は、消すものの全部と、残す thread の題名と理由の全文を出す。消せるのは最後の報告が `done` で、その後に追加の依頼を受けておらず、作業中・許可待ち・エラーでなく、thread が `worktrees.txt` に記録した worktree がどれも未コミットの変更なしで、ブランチが取り込み済みの thread。取り込み済みは、先頭のコミットが default branch の祖先か、先頭のコミットを含む PR がマージ済みのとき（`gh api graphql` を worktree 1 つにつき 1 回呼び、先頭のコミットの `associatedPullRequests` を見る。squash merge・merge commit・検証用や agent slot のように自分の PR を持たないブランチを拾い、未マージなら merge queue 中の PR を理由に添える。PR の検索（`is:pr <SHA>`）は本文やコメントで SHA に言及しただけの PR も返すので使わない）。消すのは記録した worktree とローカルブランチ、thread の terminal、thread の claude の一時フォルダ（Claude Code が `/tmp/claude-<uid>/<作業フォルダ>/<会話の id>/` に作る scratchpad など。セッションが終わっても数日残るため。場所が確かでないときは理由を出して残す）で、thread のフォルダは `threads/.deleted/` へ移す。移した後に報告の写し（`reports/`）を減らす。中身が後の写しか `report.md` にそのまま含まれる写しを消し、それでも 2 つ以上残れば `claude -p`（haiku・ツールなし）に `summary.md`（頼まれたこと・決めたこと・結果とコミット・未確認の点や残したこと）を書かせてから、最後の写しのほかを消す。要約に失敗したら写しは残して片付けは続ける。`--merged` を付けると、マージ後の片付けをする（user が PR のマージを伝えたとき・`/pj-threads:merged` を打ったときに coordinator が呼ぶ）。判定は上と同じで、違うのは、一覧の承認を省いてその場で消すこと、取り込み済みを確かめた worktree が 1 つも無い thread（`worktrees.txt` が無い・記録した worktree がもう無い）を消さないこと、残す理由が merge queue 中の PR だけの thread は、その PR を thread の `prs.json` に「マージされたら片付ける」印つきで書き、見張りがマージを確かめたら `--pr-merged <id>`（渡した thread だけを同じ判定で消す）で消すこと。coordinator が自分で main に取り込んだことはきっかけにしない。消す呼び出し（id つき・`--merged`・`--handoff`・`--pr-merged`）は project のフォルダの `cleanup.lock` で 1 本ずつにする（`--pr-merged` は取れなければ待たずに終わり、ほかは最大 3 分待つ）。見張りは 5 分ごとに `bin/pr-watch` で thread の PR を見る: `worktrees.txt` の worktree のうち upstream のある（push した）ブランチの PR を `gh api graphql`（GitHub の repo ごとに 1 回）で探して `threads/<id>/prs.json` に控え、マージ・マージされない close・merge queue に入った／外れた・thread が done の後の CI の失敗を、1 回の分をまとめて `[project-threads pr]` で始まる 1 行で coordinator に送る。マージされても片付けない（片付けは `/pj-threads:merged` か引き継ぎのとき）。マージ・close を扱った PR は以後見ないが、`prs.json` には残す（同じ PR を見つけ直して知らせを繰り返さないため）。送れなかった知らせは `pr-notice-pending` に残して次に送る。`message` が新しい thread に引き継ぐときは `prs.json` も移す。project に umbrella があれば、thread の外の PR（クラウドの自動実装のルーチンや、thread を通さずに作った PR）も見る: 同じ 1 回の問い合わせで、gh にログインしている user が作った open の PR のうち、umbrella か、その sub-issue か、その sub-issue の sub-issue を closes する issue かブランチ名の `<番号>-` で指すものを `<project>/prs.json` に控え、見つけたら 1 回知らせ、以後はマージ・close・merge queue の出入り・CI の失敗（失敗に変わったら）を知らせ、マージ・close を知らせたら控えから消す。thread が控えた PR（同じ `.local/hc-projects/` のほかの project の thread も）と、thread の worktree のブランチの PR は控えず（upstream の無いブランチの PR はその thread の PR にする）、thread が引き継いだら記録をその thread へ移す。`--deleted` を付けると、片付け済みの thread（`threads/.deleted/`）の写しを同じように減らす（id を付けなければ写しをいくつ消すか・要約を作るかの一覧だけを出し、一覧に載った id を付けると判定し直して処理する。`summary.md` がある thread と、写しが 1 つ以下の thread には何もしない）。リモートのブランチは消さず、片付けた id は使い直さない）を、thread は `bin/report`（`done` / `blocked` / `needs-you` / `waiting` の報告。coordinator の入力に届く。`waiting` には `--within <分>` で完了見込みを付ける。`--detail-file` のファイルは報告ごとに thread のフォルダの `reports/<時刻>-<status>.md` へ写し、coordinator にはその写しのパスを送るので、前の報告の詳細は消えない。報告の 1 行と `status.json` の `contextTokens` には、会話の記録の最後の assistant の `usage` から取った thread の context の大きさ（トークン数。claude の statusline と同じ値）を付け、取れなければ付けずに報告する。coordinator が許可の確認や認証のダイアログで止まっていて `hc send` が断ったときは、記録（`status.json`・ラベル・詳細の写し）はしたまま終了コード 3 で終わり、記録は済んでいて打ち直さなくてよいことを出力で伝え、送れなかった報告を thread のフォルダの `report-pending` に残す。見張りが 1 分ごとに `bin/resend-reports` で、thread が送ったときと同じ `<hc from="<thread の terminal>">` の形に「後から送り直した」ことを添えて送り直す。その後に次の報告をしたか引き継いだ報告は送らずに消す。同じ報告を打ち直したときは、記録はし直さず送信だけをやり直す）を呼ぶ。`open` は coordinator の terminal の子として見張り（`bin/watch`）を起動し、`waiting` の完了見込みを過ぎても次の報告が無い thread と、一度も報告が無いまま会話の記録が 10 分更新されていない thread（許可待ちを除き、thread ごとに 1 回）を coordinator に知らせる（`open` が渡した coordinator の claude の PID が消えたら終わる。terminal の子でも、`open` を打ったシェルが残る限り hc は止めないため。開き直すと新しい見張りが前の見張りを止めるので、project ごとに 1 本で、動いている見張りの PID は project の `watch.pid`）。`open` は同じく coordinator の terminal の子として、クラウドのセッション（claude.ai の自動実装など）の知らせの常駐（`bin/cloud-watch.mjs`）を起動する。常駐は project の `cloud-sessions.jsonl`（自動実装を呼んだときに記録される）にある呼び出しの着手・終わり・止まった・期限を過ぎたを、`bin/cloud-notice` で `[project-threads cloud]` で始まる 1 行にして coordinator に送る（送れなければ `cloud-notice-pending` に残し、次の見回り・送信で送り直す。動いている常駐の PID は `cloud-watch.pid` で、見張りと同じく開き直すと前の常駐を止める）。読む先は手元の設定 `~/.config/project-threads/cloud-watch.conf` の `SOURCE=` で選ぶ（plugin にも対象の repo にも書かない）。既定の `github` は、自動実装が GitHub に残すラベル（`auto-impl:running`・`auto-impl:failed`）と head が `implflow/<issue>` の PR を `POLL_SEC`（既定 90）秒ごとに gh の REST で読む。見るのは終わっていない呼び出しだけで、無い間は gh を呼ばない。ある間は repo ごとに 1 回の見回りで 3 回（running の issue・failed の issue・新しい順の PR）呼ぶ（PR が 1 ページに収まらないときと、failed を初めて見た issue で呼ぶ前から付いていたかを events で確かめるときだけ足す）。着手・draft PR で終わった・止まった（呼んだ後に failed が付いた）のほか、呼んでから `NO_START_MIN`（既定 15）分 running が付かない・`NO_END_MIN`（既定 180）分たっても running のまま・running が外れたのに PR も failed も見えないを知らせ、`GIVE_UP_MIN`（既定 1440）分で見るのをやめる。判定の状態は project の `cloud-github-state.json`（初めての起動では、いまの状態を控えるだけで知らせない）。`bin/cloud-watch.mjs --once <project のフォルダ>` で 1 回だけ見回れる。`SOURCE=workers` は、状態を集める Cloudflare Workers（cloud-session-hub）の設定（`~/.config/cloud-session-hub/config` の `URL=` の行と、Keychain のサービス名 `cloud-session-hub` の手元用のトークン）を使い、Node 22 の組み込みの WebSocket で Workers につなぎっぱなしにして出来事を 3 秒まとめて知らせる。処理した出来事の通し番号を `cloud-cursor` に書き、つなぎ直すたびにそこから後を読み直す（初めての起動では過去を流さない）。60 秒ごとの ping に 10 秒答えが無ければつなぎ直す。このとき `pr-watch` は thread の外の PR のマージ・close を Workers の issue の表にも書く（書けなければ `cloud-hub-pending` に残して次に書き直す）。`workers` で URL が無いときと、`SOURCE=` の値が違うときは、常駐を起動しない。別の project の coordinator へ依頼を送る（回送）ときは、coordinator が user の承認を得てから `bin/relay <自分の project のフォルダ> <送り先の project のフォルダ> --file <本文>` を呼ぶ。送り先の `project.json` の coordinator の terminal で、その project の coordinator の claude が動いているときだけ、先頭に `[project <送り元の名前> relay] 送り元: <フォルダ>` を付けて送る（シェルや terminal が無いときは送らずに失敗する。作業の結果を返す経路は無く、受けた coordinator が受け取ったことだけを知らせる。下の「project-threads の回送」）。project の umbrella（project の作業をまとめる親 issue）は、coordinator が user に頼まれて `bin/umbrella <project のフォルダ> <owner/repo#番号 か issue の URL>`（外すときは `--clear`）で登録する。user は言葉で頼むほか、`/pj-threads:umbrella <owner/repo#番号 か issue の URL>`・`/pj-threads:umbrella --clear` を打ってもよい（引数なしの `/pj-threads:umbrella` はいまの登録を伝える）。名前空間の `pj-threads:` は省けない（`/umbrella …` は command にならない）。`gh issue view` で読めることと、project を置いた checkout の repo の issue であることを確かめてから、`project.json` の `umbrella` と `umbrellaTitle`（登録した時点の題名）に書き、一覧のヘッダに `owner/repo#番号 題名` を出す。coordinator は user に次の一手を聞かれたときと作業の区切りに `bin/next-actions <project のフォルダ>` を呼び、project を置いた checkout で作者の plugin `devflow` の skill `/next-actions <番号>` を `claude -p`（plugin を `--settings` で有効にする・haiku・読み取りのツールだけ・MCP なし・セッションを残さない・10 分で打ち切り・同時に 1 本）で 1 回回して、AFK と HITL の行を受け取る。報告の全文は project の `next-actions.md` に残し、失敗したときは前のものを残す。coordinator の会話が長くなったら、coordinator に「引き継いで」と言うか `/pj-threads:clear` を打つ（どちらも同じ手順）。coordinator の prompt の改訂を効かせたいときは、「終わらせて」と言うか `/pj-threads:exit` を打つ。coordinator は同じく progress を書いて `bin/handoff --exit` を呼び、開き直しのコマンド（`hc-pj <name> --new`）を user に伝える。補助はターンの終わりと片付けを待ち、片付けの結果を progress の末尾（「## 終了の前に handoff が足したこと」）に足してから `/exit` を打って自分も終わる。見張りは coordinator の claude の PID が消えた次の周期（60 秒以内）に終わる。開き直した会話は「会話を始めるとき」の手順で progress を読んで続ける（`/clear` では system prompt が新しくならないため）。以下は `clear` の流れ。coordinator が進行状況を `memory/progress.md` に書いて `bin/handoff` を呼ぶと、補助がそのターンの終わりを待って coordinator の terminal に `/clear` を打ち、続けて progress と thread の `status.json` を読むよう入力を送る。progress の保存より後に届いた報告は、`status.json` の時刻で拾う。補助はターンの終わりを待つ間に、終わった thread を `bin/cleanup <project のフォルダ> --handoff` で片付け、片付けた thread の id と残した thread の理由の種類を最初の入力に添える（判定は一覧と同じで、一覧を出さずに消す。引き継ぎを頼んだことを承認とみなし、user には聞かない。消せても、progress の「動いている thread」に id がある thread と、progress の後に `status.json` を書いた thread は残す。片付けに失敗しても `/clear` は止めず、失敗を最初の入力で知らせる）。会話の途中では、coordinator は user に頼まれたときと `--merged` のほかは片付けない。`bin/handoff` は、project memory の索引（`memory/MEMORY.md`）の行が前の整理（project の `memory-tidied` に行数を残す）から 10 行以上増えたか、要約（リンクの後ろの `— ` より後。jq の length で文字単位に数える）が 120 文字を超える行があれば、整理の候補を洗い出す thread（sonnet）も起動する（引き継ぎを頼んだことを承認とみなし、user には聞かない。候補が答えを待っている間と、前の整理の thread が終わっていない間は起動しない）。thread は終わった件にしか効かない memory と、直した要約を project の `memory-cleanup.md` に通しの番号つきで書き、`bin/memory <project のフォルダ> check` で検査する。coordinator は中身を読まずに件数だけを user に示し、承認された番号を `bin/memory <project のフォルダ> apply <番号...>`（`all`・`all --except <番号...>`・`<番号>-<番号>`・`none`）で行う。外す memory は `memory/archive/` へ移して索引から行を外し、要約は索引の行を書き換え、候補のファイルを消す。全件を先に検査し、1 件でも通らなければ何も変えない（名前を渡す `archive <名前>...`・`summary <名前> <新しい要約>...` もある）。thread は起動時に索引を読まず、brief の「関係する memory」に挙がったファイルを読む（brief にその欄が無ければ、これまでどおり索引を読む）。`/clear` では prompt と許可の更新は効かないので、効かせるには開き直す。振る舞いは `prompts/coordinator.md` と `prompts/thread.md` で決まる。`.local/` は repo の `.gitignore` に入れておく。project の `CLAUDE.md` にほかのファイルを `@` で取り込むと、thread が起動時に許可の確認で止まる。テストは `project-threads/tests/run.sh`（`hc`・`claude`・`herdr-app`・`gh`・`curl`・`security` を偽物に差し替える。`jq` と `node` と `git` が要る） |

## 入れ方

フォルダを `~/.config/herdr-app/mods/` にコピーし、`herdr-app check ~/.config/herdr-app/mods/<name>` で確認する。

`right-sidebar-local` は、コピーの前に `pnpm -C right-sidebar-local install` を流して `pele.js` を写しておく（git に入れていない）。`node_modules` はコピーしなくてよい: `rsync -a --exclude node_modules --exclude tests right-sidebar-local/ ~/.config/herdr-app/mods/right-sidebar-local/`。pane として開くなら `herdr-app do pane.split '{"direction":"right","mod":"<name>"}'`。

## 右サイドバーのパネルを足すとき

`right-sidebar-github` / `right-sidebar-ci` / `right-sidebar-local` は、同じ内容の `common.js`（repo ごとの取得結果と herdr のタブごとの表示の記憶、詳細の開閉、命令の受け取り）を 1 部ずつ持つ。Herdr は mod フォルダの外を import できないためで、直すときは 3 部とも同じ内容にする。

パネルを足すには、`common.js` を持つ mod フォルダを作り、`right-sidebar/main.js` の `PANELS` と `route` に行き先を足し、layout の `right-sidebar` の stack に子を足す。

## project-threads の一覧を terminal で開く（project-threads-tui）

[project-threads-tui](project-threads-tui/) は、project-threads の一覧（mod）と同じ情報を、terminal の中で動く画面（node と [Ink](https://github.com/vadimdemedes/ink)）として出すもの。rex（Superlogical の terminal）の pane に置く想定で作った。mod ではないので `~/.config/herdr-app/mods/` には置かず、この repo の中から直接動かす。一覧と thread の状態は中核の `pj ls --json --watch` から読み、thread の画面は `pj attach`、回答欄の答えは `pj answer` で扱う（`pj` は TUI のフォルダからの相対パス `../project-threads/bin/pj` で呼ぶ）。hc・Herdr・Tern と thread のファイル・`project.json` には直接触らない。どの thread をどの見出し・タブに入れるかは `pj ls` が決めた値（`group`・`tab`・`summary`・`tabs`）をそのまま描き、自分では判定しない。回答の 1 行の形、送信済みの印を出す条件と、色・ラベル・経過時間などの表示は、mod と同じ `project-threads/state.js`・`answer.js`・`question-view.js` を import して使う（写しは作らない）。

- 入れ方: `pnpm -C project-threads-tui install`（依存は `package.json` で版を固定し、`pnpm-lock.yaml` を git に入れる）。node 22 以上
- 起動: `node project-threads-tui/main.mjs <project のフォルダ>`（1 project に 1 つ）。rex では、shell の pane で `project-threads-tui/open-in-rex.sh <project のフォルダ> [幅の割合（%）]` を打つと、その pane の右に開く（`rex split --focus=false`。打った shell の PATH を写す）
- 出すもの: ヘッダ（project の名前・未回答の質問の数・thread の数・umbrella）、4 つのタブ（要対応・作業中・待ち・対応完了）と件数、見出しごとの行（id・質問／回答を送信済みの印・題名・モデル・context の大きさ・経過時間と、質問の一言か報告の要約）。質問（`question.md`）のある行で Enter を押すと質問の Markdown を開く（見出しは太字と下の線、推奨の選択肢は色と「推奨」の印、表は日本語の幅で桁をそろえる）。それ以外の行で Enter を押すと、`pj attach` で thread の画面を開く（Ink の画面を止めて端末を渡し、戻ったら描き直す）。開けなければ（terminal が動いていないなど）、`pj attach` の理由を一覧の上に一言で出す
- 回答欄: 質問を読んでいる間に選択肢の記号（`A`〜`Z`、小文字も可）を押すと、回答欄の先頭に `A。` を入れて回答欄へ移る。選択肢でない文字（日本語の確定など）を打つと、回答欄へ移ってそのまま入る。Enter は改行、`Ctrl+S` で送る（kitty keyboard protocol で ⌘ が届く terminal では ⌘Enter も）。`Tab` で質問と回答欄を行き来し、`Esc` で一覧に戻る。送るのは `pj answer`（mod と同じ `bin/answer`）で、1 行の形も同じ `<id> は <答え>（一覧の回答欄から）`。送れなければ `pj answer` の理由を回答欄の下に出す（待ちの上限は 150 秒）。日本語の変換は terminal が受け持ち、TUI は回答欄のカーソルの位置に terminal のカーソルを置く（変換中の文字がそこに出る）
- 一覧のキー: `↑↓`（`j` `k`）で行、`←→`（`h` `l`・`Tab`）か `1`〜`4` でタブ、`q` か `Ctrl+C` で終わる
- 読み方: `pj ls <project> --json --watch` を子のプロセスとして 1 本流し、届いた一覧の行を描く（変わったときだけ届くので、何も起きていない間は何もしない。監視の仕組みは「project-threads の入口 `pj`」の節）。`pj ls` の stderr の最後の 1 行を画面の上にエラーとして出し、次の一覧の行を受けたら消す。`pj ls` が終わったら、理由を出して 2 秒後につなぎ直す。経過時間の表示は 30 秒ごとに描き直して進める
- mod にあって、まだ無いもの: タブで開く・停止、最後の報告のファイルを開く（質問が回答済みになった後は報告の要約だけを出す）、方針（自律的にやってよいこと・確認すること）の欄
- テスト: `pnpm -C project-threads-tui test`（`node --test project-threads-tui/tests/*.test.mjs`）

## project-threads の「自律的にやってよいこと」「確認すること」

coordinator と thread が user に聞かずに進めてよい操作と、進める前に user に確認する操作を、user が手でファイルに書く。全 project 共通と repo 固有のそれぞれに、coordinator 用と thread 用の 2 つがある。どれも `## 自律的にやってよいこと` と `## 確認すること` の 2 つの見出しの下に `- ` で 1 行ずつ書く Markdown で、無くても project は動く（書いていない操作は、これまでどおり破壊的・外向きなら確認する）。

| ファイル | 対象 | 雛形 |
|---|---|---|
| `~/.config/project-threads/coordinator-rules.md` | 全 project の coordinator | `project-threads/templates/coordinator-rules.md` |
| `~/.config/project-threads/thread-rules.md` | 全 project の thread（coordinator も従う） | `project-threads/templates/thread-rules.md` |
| `<repo の元の checkout>/.local/hc-projects/repo-coordinator-rules.md` | その repo を扱うどの project の coordinator も | `project-threads/templates/repo-coordinator-rules.md` |
| `<repo の元の checkout>/.local/hc-projects/repo-thread-rules.md` | その repo で作業するどの project の thread も（coordinator も従う） | `project-threads/templates/repo-thread-rules.md` |

- 振り分けの目安: thread がいつも守る行いは thread 用。coordinator が判断して brief に書けば足りるもの（自律的に回してよい skill、待ちの段取りなど）と、coordinator だけがする操作（取り込み・push・片付けなど）は coordinator 用。coordinator は thread 用も読むので、両方に当てはまる行は thread 用に 1 回だけ書く
- 食い違うときは repo 固有が共通より優先する。同じファイルの中で両方の欄に当たる操作は確認する。「やってよい」と書いても、Claude Code の許可の確認は別に出る。thread の役割（取り込み・worktree の削除・thread の起動は coordinator）は変わらない
- coordinator は prompt の指示で 4 つのファイルを読む（許可の確認なしに読める）。書き換えは次に読んだときから効く
- thread はファイルを読まない。`bin/start` が thread の prompt を書き出すとき、共通の `thread-rules.md` と、repo 固有の `repo-thread-rules.md` の中身を末尾の「決まり」の節に写す。説明のコメント（`<!-- … -->`）と空の欄は写さず、写す物が無ければ節を作らない。repo 固有は project を置いた repo の分を写し、`start` に `--repo <パス>`（繰り返せる。worktree のパスでもよい）を付けると、付けた repo の分だけを写す。写した repo は `thread.json` の `repos` に残り、`message` の引き継ぎも同じ repo で起動する。prompt に写していない repo で作業するときだけ、thread はその repo の `repo-thread-rules.md` を読む
- 書き換えが thread に効くのは、次に起動する thread から。動いている thread と、`message` で再開した thread には効かない（claude は `--resume`・`--continue` で再開すると元の system prompt のまま続く）。coordinator の指示の改訂も、`bin/open <name> --new` で開いた coordinator にだけ効く
- `bin/open` は新しい project を作るとき、その repo に `repo-coordinator-rules.md`・`repo-thread-rules.md` が無ければ雛形を置く。全 project 共通のファイルと、既にある repo・project を置いていない repo のファイルは手で作る: `mkdir -p ~/.config/project-threads && cp project-threads/templates/coordinator-rules.md project-threads/templates/thread-rules.md ~/.config/project-threads/`、`mkdir -p <repo>/.local/hc-projects && cp project-threads/templates/repo-coordinator-rules.md project-threads/templates/repo-thread-rules.md <repo>/.local/hc-projects/`
- 一覧の pane のヘッダの「方針 N ▸」（N は項目の数。無ければ「方針 未設定」）を押すと、project を置いた repo と、thread の `worktrees.txt`（片付け済みを含む）に出てくる repo の、coordinator 用と thread 用の欄を開く。全 project 共通のファイルは出さない。開いたときと 30 秒ごとに読み直す

書き方の例（`herdr-app-mods/.local/hc-projects/repo-coordinator-rules.md`）:

```markdown
## 自律的にやってよいこと

- user の動作確認が済んだ変更を取り込んだ main は、聞かずに origin に push する（CI が無い）

## 確認すること

- main への取り込み
```

## project-threads の thread と auto-memory

thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）は `--settings` に `autoMemoryEnabled: false` を渡し、auto-memory（Claude Code が repo ごとに `~/.claude/projects/<名前>/memory/` に書き溜めるメモ）を切る。thread は auto-memory に書かず（学びは project memory に書く）、要る場面でだけ索引を読めばよいのに、切らないと索引（zumen-engine で約 10k トークン）が毎回の入力に載るため。coordinator・通常のセッション・`claude -p` の子は切らない。

同じ `--settings` に `promptSuggestionEnabled: false` も渡し、次の入力の候補（prompt suggestion）を切る。thread の入力は coordinator が送るので候補は使われないのに、ターンごとに候補を作る呼び出しが走るため。coordinator は user が打つので切らない。

- `start` は thread の prompt に、project を置いた repo の auto-memory の索引（`memory/MEMORY.md`）のパスを書き、DB・本番・環境の停止・デプロイ・CI の癖に触れるときに読ませる。フォルダの名前は、元の checkout（worktree なら main の側）のパスの英数字以外を `-` にしたもの。索引が無い repo では、その行を書かない
- coordinator は起動時に索引を読み込んでいるので、効きそうなメモを brief の「関係する memory」に挙げる
- 効くのは新しく起動した thread から。切る前に起動した会話を `message` で再開すると、system prompt は起動時のまま（索引を読む行が無い）で、会話の冒頭に入った索引は履歴に残る

## project-threads の質問

thread が `blocked` / `needs-you` を報告して user の判断が要るとき、coordinator はチャットに本文を書かず、thread ごとの質問のファイル `threads/<id>/question.md` に書く。チャットには `t052 が判断待ちです: 通知の重複をどちらの案で直すか（一覧の要対応で読めます。未回答 2 件）` のように、質問の最初の見出しを添えた 1 行だけを返す。複数の thread から続けて届いても、前の質問がチャットで流れない。`done` の報告が user の判断を求めている件（報告の「人の判断が要るもの」、取り込む前に user がする確認など）も、チャットで聞かずに質問のファイルに書く（下の質問だけの行）。1 つの報告に問いが複数あるときは、1 回に 1 問だけを書き（見出しに「全 N 問中 n 問目」、末尾にこれまでの答えとこのあとの問いの題名）、答えを受けるたびに同じファイルを次の問いで書き直し、最後の答えを受けてから全部の答えをまとめて thread に送る。`message` は送るたびに質問を回答済みにするため、途中の答えは送らない。

coordinator が自分で立てた問い（`done` の報告・見張りの知らせ・回送から立てたものと、どの thread にも属さないもの）も質問のファイルに書く。こちらは元の thread のフォルダではなく、`bin/ask <project> "<題名>" <質問のファイル>` が作る質問だけの行に置く。`ask` は thread と同じ番号の列で `threads/<id>/` を作り、`thread.json`（`kind: "question"`。claude は起動しないので terminal も会話の id も無い）と `question.md` を置く。一覧は terminal の無い行のうち質問のあるものをあなた待ちに出すので、一覧の mod は変えていない。元の thread のフォルダに書かないのは、`message` がその thread に何かを送るたび・`report` が `done` のたびにその thread の質問を回答済みにするのと、元の thread が片付け済みのことがあるため。質問だけの行には `message` で送れず（送ると断る）、coordinator が答えに沿って動いてから `close-question` で閉じる。閉じた行は `cleanup` が消せる（`--merged` では消さず、引き継ぎのときに片付ける）。`thread-count` は数えず、`projects` の最近の題名にも出さない。チャットで聞くのは、user の直前の発言への聞き返しと、提案した 1 つの操作（thread の起動・回送・片付けなど）をしてよいかの確認だけ。

- 中身は Markdown で、題のすぐ下に何の話かを 1〜2 文で書き、見出しは「決まっていないこと（聞きたいこと）」「選択肢」（A・B…、各案の選ぶとどうなるか・得るもの・失うもの）「決めないと何がいつ起きるか」「元の計画との食い違い」「事実と根拠」「推奨が成り立つ条件」「推奨」の順。何を聞かれているかを user が最初に読めるよう、聞きたいことと選択肢を先に置く。一覧は節を見出しの名前で読むので、古い順番で書いた質問もそのまま読める。形は `prompts/coordinator.md` の「user に判断を仰ぐ」にある。1 つの thread に未回答の質問は 1 つで、同じ thread が続けて聞いたら coordinator が書き直す
- 一覧の pane で、質問のある thread の行に「質問」と質問の見出しが出て、ヘッダに未回答の数（`質問 N`。押すと要対応のタブに戻る）が出る。質問のある thread は、terminal が無くても（マシンの再起動など）要対応のあなた待ちに入る
- あなた待ち・行き詰まりの行を押すと、pane の中で質問を Markdown で開く（長ければ pane の中でスクロールし、「← 一覧」で戻る）。質問が無ければ最後の報告の写し（`reports/`）を、写しも無ければ `status.json` の要約を出す。質問と最後の報告は切り替えられる。thread の画面は詳細の「画面」か、行の上のボタンで開く。許可待ちとエラーの行は、これまでどおり押すと画面を開き、行の上の「詳細」で質問か最後の報告を開く
- user は答えをチャットで「t052 は A」のように返すか、質問の画面の下の回答欄から送る。回答欄の上には質問の選択肢（`### A: <案の名前>` の見出し）のボタンが並び、押すと回答欄の先頭に記号（`A。`）が入り、キャレットは末尾に来る。⌘Enter か「送る」で、`bin/answer` が coordinator に `t052 は A。<補足>（一覧の回答欄から）` の 1 行を、user がチャットに打ったのと同じ素の入力として送る（hc に `<hc from>` で包ませないよう `HC_TERMINAL_ID` を外す。回答欄の改行は ` / ` に置き換える。複数行は Claude Code が貼り付けた文として包むため）。coordinator の入力欄に何か見えれば待たずに Ctrl+S で退避してから送り（user は回答欄で打っているので、入力欄が変わらなくなるのを待たない）、退避した書きかけは送った後に入力欄へ戻る。質問が回答済み・coordinator が動いていない・許可の確認で止まっているときは送らず、理由を回答欄の下に出す（文は残る）。送れたら回答欄を空にして質問の画面を閉じ、一覧に戻る（一覧の上に送ったことを 20〜50 秒出し、その行の「質問」の印は、回答済みになるか question.md が次の問いに書き直されるまで「回答を送信済み」になる）。送った文は `threads/<id>/answers.log` に残す。一覧は mod の写しで動くが、`bin/answer` は coordinator と同じ bin/ のものを使う（`bin/open` が `project.json` の `coordinator.bin` に書く。書く前に開いた coordinator は、開き直すまで回答欄から送れない）。coordinator は `bin/message` で thread に送り、`message` は送れた後に `question.md` を `threads/<id>/questions/<時刻>.md` へ移して末尾に送った本文を足す（回答済み。一覧から消える）。thread が答えを待たずに `done` を報告したときは `bin/report` が同じように移し、答えを送らずに済ませた件は coordinator が `bin/close-question <project> <id> "<結末>"` で移す。過去の質問と答えは `questions/` に残り、`cleanup` で thread のフォルダと一緒に `threads/.deleted/` へ移る。未回答の質問がある thread は、`done` でも `cleanup` が残す（片付けると一覧から消える）
- 一覧は `threads/` を `watchFolder` で見張り、`question.md` の書き込みと移動で読み直す（coordinator の Write は terminal の変化を伴わないため）。thread のフォルダそのものの作成・移動でも読み直す（`cleanup` は terminal を消した後にフォルダを `threads/.deleted/` へ移すため）
- 質問のファイルを書く決まりは coordinator の prompt にあるので、効くのは `bin/open <name> --new` で開いた coordinator だけ（`--resume`・`--continue` は元の system prompt のまま続く）。`message`・`report`・`close-question` での移動と一覧の表示は、取り込みと一覧の写しの置き直しで効く

## project-threads の完了の報告

thread の `done` の詳細（`--detail-file`）には、見出し「確認した根拠」（完了条件ごとに、確認した方法。実行したコマンドと結果）と「前提との食い違い」（brief の前提と食い違った事実。無ければ「なし」）の 2 欄が要る。coordinator は done を user に伝える前に、この 2 欄だけを読む。thread の言い切りをそのまま user に流さず、brief の前提の誤りを後の thread に持ち越さないため。

- `bin/report` は、`done` に `--detail-file` が無いか、2 つの見出しのどちらかが無い・見出しの下が空のとき、何も記録せず送らずに失敗し、書き足す見出しの雛形を出力する。見出しの段と後ろの補足（「確認した根拠（完了条件ごと）」など）は問わない。中身が欄を埋めただけかは見ない
- 1 つ目の欄は、名前を「確認した根拠」に改める前の「確かめた根拠」も受け付ける。改める前の指示で起動した thread は、再開しても system prompt が起動時のままで古い名前を書くため。失敗の出力の雛形は新しい名前だけを出す
- 欄を求める指示は prompt にあるので、新しく起動した thread と `bin/open <name> --new` で開いた coordinator にだけ効く。前に起動した thread も `report` の失敗の出力で欄を知って書き足せる。開き直していない coordinator は 2 欄を読まないが、詳細の写しはこれまでどおり届く

## project-threads と hc の境目

`bin/` のスクリプトは hc を直接呼ばず、`bin/_host.sh` の `host_*` だけを使う。別の terminal で動かすときは、同じ関数を持つ実装に替える。`hc events --json` の行の読み替え（`bin/hc-events.mjs`・`bin/hc-terminals.mjs`）は `host_events` の hc の実装の一部で、`pj ls --watch` の本体は hc の行の形を知らない。Claude Code の画面や会話の記録の読み方は `bin/_lib.sh` にあり、host には入れない。

`bin/` は Herdr アプリ（`herdr-app`）も直接呼ばない。一覧の pane を割って開く・前回の一覧の pane を閉じる・進み具合のタブを開くか選ぶ処理は、Herdr の画面の側の処理の置き場 `herdr/` のスクリプト（`herdr/open-list`・`herdr/open-overview`）にある。`bin/open`・`bin/overview` は、Herdr アプリの terminal の中（環境変数 `HERDR_SESSION` がある）でだけそれを呼ぶ。それ以外では一覧・タブを開かない旨を stderr に出して、coordinator の起動・進み具合の取り直しはそのまま進める。一覧の pane を開けなくても project は開く。開いた pane の番号は `herdr/open-list` が stdout で返し、`bin/open` が `project.json` の `listPane` に記録する。一覧を開かなかったとき（Herdr アプリの外・開けなかった）は記録を消す（古い番号が別の pane に使われた後に、その pane を閉じないため）。

## project-threads の入口 `pj`

`bin/pj` は `bin/` のスクリプトを呼び分ける入口。`pj open`・`pj start`・`pj message`・`pj report`・`pj answer` は、後ろの引数をそのまま `bin/<サブコマンド>` に渡す（`pj answer` は一覧の回答欄の答えを送る `bin/answer`。TUI が使う）。`bin/` のスクリプトはいまのパスのまま使える（`project.json` の `coordinator.bin` と、動いている coordinator・thread の prompt が絶対パスで呼ぶ）。`pj` は symlink から呼んでも、symlink の先の `bin/` を使う。

- `pj ls <project のフォルダ> [--json]`: thread の一覧を出す。`--json` は、一覧のタブ（要対応・作業中・待ち・対応完了）の判定まで済ませた JSON（`version`・`project`・`umbrella`・`watch`・`tabs`・`threads`）。`watch` は、一覧が変わりうるときに中身が変わるフォルダの絶対パス（いまは `<project のフォルダ>/threads`）。my-agents はここを監視して読み直す。画面（TUI・後で作る Tern のプラグイン）と my-agents が、thread のファイルの置き場所や判定の写しを持たずに同じ一覧を読むための形。thread ごとに見出し（`group`）・タブ（`tab`）・要約（`summary`）のほか、画面が thread のファイルを読まずに描けるよう、モデル（`model`）・質問の題名（`question`）と全文（`questionText`）・最後の報告（`report`。`contextTokens` を含む）を出す。`report` の項目は `status.json` に欠けていても消さずに null にする。`--json` が無ければ、タブ・見出し・id・題名・要約をタブ区切りで出す
  - 本体は `bin/pj-ls.mjs`（node）。判定は `state.js`（`rowsOf`・`tabOf`・`tabCountsOf` など）をそのまま使い、thread のファイルは `bin/thread-files.mjs` が一覧の mod（`main.js` の thread の読み込み）と同じ規則（`state.js` の `threadIdsOf`・`threadOf`）で読む。terminal の様子は `bin/_host.sh` の `host_terminals` から取る（thread の動いている terminal の分だけ host に問う）
  - `version` は、項目を消す・意味を変えるときだけ上げる。項目を足すだけなら上げない
  - host から terminal の様子を読めない・10 秒待っても応答が無いときは、全部を止まった thread として出さずに失敗する。`threads/` が無い・壊れた `thread.json`・`status.json`・`project.json` があるときも、誤った一覧を出さずに、読めなかったファイルを 1 行出して失敗する
- `pj ls <project のフォルダ> --json --watch`: 一覧の JSON（`--json` と同じもの）を改行の無い 1 行に詰めて、起動してすぐ 1 行出し、その後は中身が変わったときだけ 1 行出し続ける（TUI が使う）。`--watch` は `--json` と一緒のときだけ受ける
  - 変化の受け方: terminal の変化は `bin/_host.sh` の `host_events`（host の terminal 全部の様子を変わるたびに 1 行で流す。hc では `hc events --json` を `bin/hc-events.mjs` で `host_terminals` と同じ形に読み替える）で、`threads/` と `project.json` の変化は project のフォルダの `fs.watch`（macOS では FSEvents）で受ける。取りこぼしに備えて 30 秒ごとに stat で見比べ（変わったファイルだけ開く）、動いている thread の terminal のうち `thread.json` をまだ読めていないものは 1 秒おきに読み直す。何も起きていない間は host に問い合わせず、ファイルも読み直さない。周期的に `pj ls --json` を呼ぶ形は、thread 32 の project で 1 回 CPU 0.19〜0.32 秒かかり、何も起きていない間も CPU を使い続けるので取らない
  - 読めないファイルがある間は、理由を stderr に 1 行出してその回の一覧を出さずに監視を続け、直ったら次の変化で出す。host から変化を受けられなくなったら、理由を stderr に 1 行出して 1 で終わる（つなぎ直すのは呼び出し側）
- `pj attach <project のフォルダ> <thread の id>`: thread の terminal の画面を開く（`host_attach`。hc なら `hc attach`）。thread が無い・`thread.json` に terminal が無い・terminal が動いていないときは、理由を出して失敗する

## project-threads の done の後の入力と報告の印

thread の最後の報告が、続きの依頼を受けないまま残っていることは、thread のフォルダの `report-current`（`<status> <報告の時刻>` の 1 行。報告の印）で表す。一覧・`cleanup`・`start` の「並行して動く thread」はこのファイルを読む。hc の terminal のラベル（`report`・`report.at`）は、thread のフォルダを見ない sidebar（`my-agents` の `kids.js`）のための写し。一覧の mod と `my-agents` の件数は、ラベルの時刻の変化を `threads/` を読み直すきっかけにも使う（`threads/` の監視が止まっても報告が遅れないように）が、判定には使わない。`bin/` は印のファイルを変えてからラベルを変える。

thread が入力を受けると、UserPromptSubmit の hook（`bin/prompt-submitted`）が前の報告の印を消す。done の後の「coordinator に伝えた？」のような入力に、thread がツールを使わず返事だけで答えたら、Stop の hook（`bin/turn-stopped`）が done の印を付け直す。ツールを使ったターンと、done 以外の報告の後では付け直さない。

- Stop の hook は入力を受け取ったらすぐ終え、判定は後ろのプロセスで行う。claude は hook が終わるまでターンを終えず、アカウントによっては最後の返事を hook が終わった後に会話の記録に書くため。付け直すまでの間（1 秒以内）、一覧では未報告に見える
- 判定の間に次の入力が来ていたら付け直さない。`bin/prompt-submitted` が thread のフォルダの `input-id` に書く入力の id と、会話の記録にある最後の人の入力の id を比べて見分ける
- 後ろのプロセスの失敗は、thread のフォルダの `turn-stopped.log` に 1 件 1 行（時刻・終了コード・理由のタブ区切り）で残る。直近の 50 件だけを持つ。失敗しなければファイルはできない。全 thread の分は `tail -n 5 .local/hc-projects/<name>/threads/*/turn-stopped.log` で読める

作業中に送った続きの依頼は、入力の hook が送った時点で動いて印を消し、会話の記録には同じターンの途中（実行中のツールの結果の後ろ）に `queued_command` として渡る。渡る前に thread が前の依頼を報告すると、印が続きの入力より後に付く。

- `bin/prompt-submitted` は、入力を受けた時点の会話の記録の大きさ（バイト数）を thread のフォルダの `input-transcript-size` に書く。`report` は、記録のその位置より後ろに人の入力（`bin/turn-stopped` と同じ user の行と、`queued_command`）が無ければ、印とラベルを置かない。`status.json`・詳細の写し・coordinator への送信はこれまでどおり行う
- `input-transcript-size` が無い（この版より前の hook が動いた）・会話の記録が読めないときは、これまでどおり印を置く
- 印を置かなかった報告は、thread のフォルダの `report-unmarked.log` に 1 件 1 行（時刻・終了コード（いつも 1）・理由のタブ区切り。理由は報告の status、印を置く前と置いた後のどちらで見たか、`input-transcript-size` の値、その時点の会話の記録の大きさ）で残る。直近の 50 件だけを持つ。thread には出さない（出すと thread が報告を打ち直す）。続きの依頼を送っていない thread に行が増えていたら、入力の hook が記録の書き込みより前に動くという前提が Claude Code の版で崩れている。全 thread の分は `tail -n 5 .local/hc-projects/<name>/threads/*/report-unmarked.log` で読める
- 作業中に送った質問に thread が同じターンの中で返事だけで答えると、印が付かず、Stop の hook も付け直さない（`queued_command` を人の入力に数えないため）。一覧では未報告に出て、`cleanup` は残す
- 順番待ちに入れた入力を取り下げると（入力の hook は動いたが、入力が会話の記録に渡らない）、次の人の入力が記録に書かれるまで報告の印が付かず、一覧では未報告に出て、`cleanup` は残す
- 続きの入力が 2 件、ごく短い間に重なると見分けられない。2 件目の入力の hook が記録の大きさを測ってから 2 件目が順番待ちに入るまで（Claude Code 2.1.355 で約 40 ミリ秒）の間に、1 件目だけが thread に渡り、その時点で前の依頼を報告すると、2 件目が残っていても印が付く。その後に 2 件目を報告せずに終えるか terminal が消えると、`cleanup` の「消せる」に入りうる。2 件をまとめて順番待ちに入れた場合（間が 0.2 秒でも）は一緒に渡るので起きない
- `cleanup` は、terminal が無い・止まっている thread でも、`input-id` があれば印で続きの依頼を見分けて残す。`input-id` の無い thread（入力で印を消す版より前に報告した）は、terminal が動いているときだけ見る

## project-threads の報告の印の版の入れ替え

報告の印をファイル（`report-current`）で持つ版と、hc のラベルだけで持つ前の版を入れ替える手順。coordinator と thread は main の checkout の `bin/` を直接使うので、main を変えた瞬間に、動いている thread の全部に効く。衝突の解消や revert のやり直しは main の checkout で行わず、作業用の worktree で済ませてから取り込む。見張り・coordinator・thread の開き直しは、どの向きでも要らない。

以下の `bin/` は `project-threads/bin/`。`bin/check-report-labels` は、報告・印・ラベルの食い違いを挙げる（読むだけ）。

### 取り込む

1. 取り込むブランチの worktree の `bin/check-report-labels --working` を流し、「続きの作業中」が出たら、その thread のターンが終わるまで待つ。切り替えの瞬間に次の入力が順番待ちだと、続きの依頼を受けた thread に done の印が付き、`cleanup` の消せる側に入る
2. `git merge-tree --write-tree main <ブランチ>` が 0 で終わる（衝突しない）ことを見てから、main に `git merge --no-ff <ブランチ>` で取り込む
3. **間を空けずに** `bin/adopt-report-labels` を流す（`--dry-run` で対象を先に見られる）。失敗したら、出た理由に沿って直すか少し待って、流し直す。1 分おいてもう一度流し、取り込みの瞬間に動いていた報告を拾う（何度流してもよい）
4. `bin/check-report-labels` を流す。「印だけがある」thread は、会話を見て、続きを受けていたら `report-current` を消す。「ラベルだけが残っている」thread は、続きを受けていたら出力の `hc label` でラベルを消し、受けていなければ 3 を流し直す
5. 一覧の mod（`project-threads`）と `my-agents` を置き直す。置き直すまでは、写しのラベルを読んでこれまでどおり動く。3 より先に置き直すと、報告済みの thread が未報告に出る
6. 動いている TUI を開き直す

2 から 4 が済むまで、`cleanup`・`start`・引き継ぎを使わない。印がまだ無いので、`cleanup` は終わった thread も残し、`start` は終わった thread を「動いている」に並べる。この間に、見張りから自動の片付けを取り消した知らせが来たら（理由は「追加の依頼を受けている」と出る）、4 の後に `cleanup <project> --merged` を呼び直す。

### 前の版に戻す

1. `bin/check-report-labels` を流す。「続きの作業中」はターンの終わりを待つ。「ラベルだけが残っている」thread は、出力の `hc label` でラベルを消す（前の版の `cleanup` はラベルで判定するので、残すと、続きの依頼を受けた thread が消せる側に入る）。「印だけがある」thread は、前の版では未報告に出るだけなので、そのままでよい
2. 一覧の mod と `my-agents` を、取り込む前のコミットのものに置き直す。ラベルはこの版の `bin/` も付けるので、先に戻してもそのまま動く。逆に mod を残すと、前の版の `bin/` が書きも消しもしない印を読み続ける
3. main で `git revert -m 1 <取り込みのマージコミット>` を行い、できた revert のコミットを控える
4. 動いている TUI を開き直す

### 戻した後に、もう一度入れる

1. **main に取り込む前に**、残った印を消す。前の版の hook は印を消さないので、続きの依頼を受けた thread にも古い印が残っている。取り込んだ瞬間から `cleanup` が印を読むため、残っていると、引き継ぎの片付けやマージの後の自動の片付けが、作業の残る thread を片付ける。前の版は印を読み書きしないので、先に消しても困らない。project のある repo ごとに、次の `-print` で対象を見てから `-delete` に替えて流し、もう一度 `-print` で 0 件を確かめる

   ```
   find <repo>/.local/hc-projects -maxdepth 4 -path '*/threads/t*' \( -name report-current -o -name input-id \) -print
   ```

2. 作業用の worktree で、main から切ったブランチに `git revert <控えた revert のコミット>` をしてから、直しのあるブランチを取り込む。revert をやり直さないと、同じブランチは `Already up to date` で何も入らず、直しを足したブランチは、`bin/` が衝突するか、衝突せずに直しの分だけが入る。`git diff --stat <直しのあるブランチ> HEAD -- project-threads my-agents project-threads-tui` に、main がその後に進めた分のほかの差が無いことを見る
3. できたブランチを、上の「取り込む」の 1 から取り込む

## project-threads のキャッシュ切れの引き継ぎ

claude の prompt cache は、最後の要求から 1 時間で切れる。切れた会話に送ると、次の要求で会話全体を cache に書き直し、入力単価の 2 倍がかかる（300k の会話なら入力 600k トークン分）。起動直後の thread は約 80k なので、大きな会話は再開せず、最後の報告を材料に新しい thread で続けるほうが安い。

- `bin/message` は、送る前に thread の会話の記録を見て、最後の API 呼び出しから 55 分以上たち、context が 150k 以上なら、送らずに引き継ぐ。terminal で claude が動いていても判定する（cache の寿命はプロセスの生死と関係ない）。ただし作業中・許可待ちの claude は止めず、これまでどおり送る
- 最後の API 呼び出しの時刻は、本体の会話の assistant の行（subagent・API のエラー・`<synthetic>` の行を除く）と、席を外した後の要約（`away_summary`。本体と同じ前置きを読むので寿命が延びる）の新しいほうの timestamp。assistant の行の時刻は要求の開始より遅く、差は直近の記録で最大 4 分半ほどなので、閾値を 60 分より 5 分短くしてある。会話の記録や応答の行が無ければ（起動直後など）引き継がない
- 引き継ぎ: 前の thread の最後の報告（`status.json` の要約と詳細の写し）・未回答の質問（`question.md`。user の答え「A で」だけでも通じるように）・移す worktree・今回の本文を brief にして、`bin/start` で「<題名>（続き）」を同じ model で起動する。起動に成功してから、前の thread の `thread.json` に `supersededBy`（引き継ぎ先の id）を書き、`status.json` を `superseded`（前の報告の要約を summary に入れ、詳細の写しは指したまま）にし、`worktrees.txt` を引き継ぎ先へ移し、質問を回答済みにして、claude が動いていれば止める。起動に失敗したら前の thread には何もせず失敗する
- 出力は `引き継いで起動 → <新 id> (<terminal>)（<旧 id> はキャッシュ切れのため再開せず。最後の API 呼び出しから N 分、context Nk）` と `THREAD_ID=<新 id>`。引き継いだ thread に `message` で送ると、引き継ぎ先を示して断る
- `status.json` が `superseded` なので、見張りは前の thread の waiting の遅れも stalled も知らせず、coordinator が会話を始めるときに質問を書き直すこともない。一覧では止まった thread（対応完了）に出る
- `cleanup` は、引き継ぎ先が残っている間は前の thread を「残す」に理由つきで出し（引き継ぎ先の brief が前の thread のフォルダを指す）、引き継ぎ先を消すときに一緒に消す（`--merged` も同じ）。worktree は引き継ぎ先だけが記録するので、前の thread の片付けが引き継ぎ先の worktree を消すことはない
- user が前の thread の画面で直接話しかけたときは `message` を通らないので、この判定はかからない。thread の prompt は、引き継げるように report.md へ worktree・変更したファイル・未完了の作業と次の手を書くよう求める（新しく起動した thread から効く）

## project-threads の coordinator の引き継ぎの提案

coordinator（opus）の prompt cache が切れると、次の入力で会話の全体を書き直す。書き込みの単価は読み込みの 40 倍で、300k の会話なら 1 回 API 換算で約 $2.2 かかる。引き継ぐ（progress を書いて `/clear`）と会話は約 110k から始まるが、progress を書くターンも cache が切れた後だと書き直しを払う。そこで、cache が温かいうちに user へ引き継ぎを提案させる。提案するかは script が決め、実行は user の承認の後（coordinator の prompt の「会話の引き継ぎ」）。

- `bin/open` は coordinator に SessionStart hook を渡し、起動・再開・`/clear` のたびに会話の id を project の `coordinator-session` に書かせる（`/clear` で会話の id が変わる）。見張りと `report` は、この id で coordinator の会話の記録から context（最後の assistant の `usage`）と最後の応答の時刻（`last_api_call_epoch`）を取る
- 見張り（`bin/watch`）: cache を延ばす時間帯（下の「project-threads の coordinator の prompt cache の延長」）の外で、coordinator の最後の応答から 50 分たち、55 分を過ぎる前で、context が 200k 以上、coordinator の hc の状態が idle か done なら、`[project-threads cache]` で始まる知らせを送る。時間帯の中では、見張りが cache を延ばすので送らない（「あと数分で切れる」が成り立たない）。知らせは user に返す 1 行を含み、ほかの作業をしないよう求める。知らせのターンで cache は 1 時間延びるので、user が戻ってから承認しても温かいうちに引き継げる。55 分を過ぎたら送らない（知らせのターンが書き直しを払う）。coordinator の会話の記録を読むのは、最後に読んだ応答から 50 分たつ時刻だけで、ほかの周期はプロセスを起動しない（その間に新しい応答があっても、その 50 分後はもっと後なので見逃さない）。記録の更新時刻では決めない。Claude Code は止まっている会話の記録も先頭の metadata の行を書き直し、行が増えないまま更新時刻が進む（最後の応答の約 41 分後に進んだ例がある）ので、更新時刻で 50 分を数えると機会を見送る
- `bin/report`: `waiting` でない報告を送るとき、coordinator の context が 200k 以上なら、報告の行の末尾に `[project-threads cache]` の添え書き（報告を扱った後に添える 1 行）を付ける。user がその場にいる作業の区切りで提案させるため。coordinator の会話の大きさが取れなくても報告は送る
- 同じ会話で提案を重ねない: 提案した会話の id と context を project の `handoff-proposed` に書き、見張りと `report` で共有する。同じ会話では、前の提案から context が 50k 以上増えるまで提案しない。`/clear` で会話が変われば数え直す
- 閾値は `bin/watch` の `CACHE_NOTICE_IDLE_MIN`・`CACHE_NOTICE_LATEST_MIN`・`CACHE_NOTICE_MIN_TOKENS`、`bin/report` の `HANDOFF_PROPOSE_MIN_TOKENS`、`bin/_lib.sh` の `HANDOFF_PROPOSE_STEP_TOKENS`
- 効くのは、SessionStart hook を渡した `open` で開き直した coordinator から（`--new` は要らない。知らせの本文が何をするかを伝えるので、前の prompt のままの会話でも動く）。開き直すと見張りも新しいコードに入れ替わる

## project-threads の coordinator・thread の prompt cache の延長

決めた時間帯（既定は平日の 9:00〜21:00。祝日は考えない）は、coordinator の prompt cache が切れる前に、見張り（`bin/watch`）が coordinator に短い入力を送って cache を 1 時間延ばす。切れた後の最初の入力は会話の全体を書き直す（opus 5.5 は書き込みが読み込みの 40 倍で、150k の会話なら API 換算で約 $1.0）が、延ばす入力は読み込みが大半で約 $0.04 で済む。報告した thread も同じ時間帯に延ばす（下の「thread の延長」）。

- 送る時刻: coordinator の最後の応答（`last_api_call_epoch`）から 50 分たち、55 分を過ぎる前。時間帯は送る時刻で見るので、9:00 より前に使われた会話も 9:00 を過ぎてから延ばし、21:00 を過ぎたら送らない
- 本文は `[project-threads keepalive]` で始まり、ツールを呼ばず「.」だけを返すよう求める（対応を本文に書くので、prompt には行を足していない）。coordinator 自身の要求なので前置きは必ず同じで、statusline の cache の残りと my-agents の丸も延びた時刻を出す。画面と会話には 1 往復が残り、ターンが終わるので、見ていない coordinator では herdr-app の通知（toast と完了の音）が出うる（thread の報告のターンと同じ出方）
- 入力欄が空でないとき: 中身は人の書きかけか、Claude Code が turn の後に出す次の入力の候補（灰色の文字）。`hc read` の画面は色を落とし、候補は会話の記録にも残らないので見分けられない。次の周期（60 秒後）も同じ中身なら Ctrl+S を押してから送る。書きかけなら退避され、送った後に Claude Code が入力欄へ戻す。候補なら Ctrl+S は何も起こさず、送った本文は候補とつながらずに届く。中身が変わり続ける（人が打っている）間は押さない
- 送らないとき: coordinator が作業中・許可待ちなど待ちでない（作業中は要求のたびに延びる）、退避がある（入力欄の上の罫線のすぐ上の行の右端に、Claude Code 2.1.325 までは `› stashed`、2.1.326 からは `draft stashed`。Ctrl+S は前の退避を上書きするか取り出してしまう）、入力欄が人の打っている途中で変わり続ける、最後の要求の cache の寿命が 1h でない（利用枠を超えて usage credits を使う間は 5m で、もう切れている）、最後の応答が API のエラー（利用枠の上限など）、55 分を過ぎてから初めて見た（PC の sleep など。切れているかもしれない）。待ちでない・退避・入力欄が空でないときは周期ごとに見直す
- 時間帯の中では、見張りの `[project-threads cache]` は送らない。時間帯の外と、止めたときは今までどおり送る。`bin/report` の作業の区切りの提案は時間帯によらない
- 止め方・時間帯の変え方: `~/.config/project-threads/coordinator-keepalive.txt` に 1 行で書く。`1-5 09:00-21:00`（曜日 1=月〜7=日 の範囲と時刻の範囲。終わりの時刻は含まない）の形か、`off` で止める。`#` から後ろは読まない。ファイルが無ければ `1-5 09:00-21:00`。書式が違えば延ばさずに記録に `setting` と残す。設定は機会ごとに読み直すので、開き直さずに効く
- 記録: project の `keepalive.log` に、cache が切れそうになった機会（会話と最後の応答の組）ごとに 1 行。タブ区切りで、時刻・project・`sent` か `skipped`・理由・最後の応答からの分・context・会話の id・相手（`coordinator` か thread の id）。`sent` の理由は、入力欄が空なら `-`、書きかけを退避して送ったら `stash`、候補だったら `suggestion`。`skipped` の理由は `outside-hours`・`late`・`draft`（入力欄が変わり続けたまま 55 分を過ぎた）・`stashed`・`working`・`blocked`・`ttl-5m`・`api-error`・`setting` など。55 分までに延ばせなかった機会は、最後に延ばせなかった理由で残す。数えるときは `awk -F'\t' '$3 == "skipped" { print $4 }' keepalive.log | sort | uniq -c`。扱っている機会は `keepalive-state` に置き、見張りが入れ替わっても同じ機会を 2 度記録しない
- 効くのは、`open` で開き直して見張りが新しいコードになった coordinator から（`--new` は要らない）

### thread の延長

thread に続きを頼む・質問の答えを送るときに cache が切れていると、受けたターンが会話の全体を書き直すか、context が大きければ `bin/message` が新しい thread に引き継ぐ（作業の文脈を失う）。見張りが `bin/thread-keepalive` を呼び、報告した thread にも coordinator と同じ時間帯・同じ時刻（最後の応答から 50〜55 分）に延ばす入力を送る。

- 送る相手: needs-you・blocked・waiting を報告した thread は時間帯の終わりまで延ばし続ける。done を報告した thread は、報告から 60 分の間の機会（報告の直後の 1 回）だけ延ばす。報告していない thread と、引き継いだ thread（superseded）には送らない。決めた根拠は、直近 14 日の thread 479 本の記録をなぞって、送り方ごとに延ばす費用と、避けられた書き直し・引き継ぎを比べた結果（pj-mod の t155）
- 本文は `[project-threads keepalive]` で始まり、ツールを呼ばず、report も打たず「.」だけを返すよう求める（thread の prompt にも同じ行がある）。この入力では、UserPromptSubmit の hook（`bin/prompt-submitted`）が報告の印を消さず、Stop の hook（`bin/turn-stopped`）が done の付け直しの判定で人の入力に数えないので、一覧の見出しと cleanup の判定は変わらない。延ばしたターンの間（数秒）だけ、thread は作業中と出る
- 送らないとき: coordinator と同じもの（時間帯の外・55 分を過ぎた・cache の寿命が 1h でない・API のエラー・作業中や許可待ち・退避がある）に加え、thread の claude が動いていないとき、入力欄が空でないとき。thread の claude は次の入力の候補を切って起動するので、入力欄に中身があれば人の書きかけとみて、Ctrl+S で退避してまでは送らない。作業中・書きかけ・退避のときは周期ごとに見直す
- 止め方: coordinator と同じ設定（`coordinator-keepalive.txt`）。thread だけを止める設定は無い
- 記録: coordinator と同じ `keepalive.log` に、相手の列を thread の id にして残す。done の報告から 60 分を過ぎた機会は `skipped done`、claude が動いていない機会は `skipped not-running`。thread ごとの扱っている機会は `threads/<id>/keepalive-state`、次に見る時刻（epoch 秒）は `threads/<id>/keepalive-due` に置く。見張りは次に見る時刻を過ぎた thread があるときだけ補助を起動する
- 効くのは、`open` で開き直して見張りが新しいコードになった coordinator の project から。hook と補助のスクリプトは、動いている thread にも次の入力から効く

## project-threads の coordinator の command

coordinator の prompt は会話の初回から毎回の入力に載る。まれにしか使わない手順（会話の引き継ぎ、umbrella の登録・解除・確認、別の project との回送）は、prompt ではなく command（`/pj-threads:clear`・`/pj-threads:exit`・`/pj-threads:umbrella`・`/pj-threads:relay`）の本文に置き、使う場面でだけ読ませる。

- user が command を打つと、本文がその入力に入る。言葉で頼まれたときと回送が届いたときは、coordinator が Skill ツールで同じ本文を読み込む（prompt にそう書いてある）。引き継ぎでは、読み込みと同じ応答で `date` も呼ばせ、回送では照合のための `project.json` の Read か一覧の読み直しと同じ応答で読み込ませて、読み込みだけの API 呼び出しを増やさない
- 本文には `bin/` と project のフォルダの絶対パスが要る（Claude Code が command の本文で置き換えるのは `${CLAUDE_PLUGIN_ROOT}` などだけで、そこから組んだパスは許可の `Bash(<bin>/handoff *)` に前方一致しない）。そこで `bin/open` が、`prompts/commands/*.md` の `{bin}`・`{project}` を置き換えて project の `coordinator-plugin/commands/` に展開し、`plugin/.claude-plugin/plugin.json`（名前 `pj-threads`）を添えて `--plugin-dir` で渡す。開くたびに作り直し、中身が同じなら置き換えない（right-sidebar の Docs タブは `.local` の Markdown を更新の新しい順に並べるため）
- `/clear` の後の会話は command を読んでいないので、頼まれる前と `/clear` の後にも効く決まり（自分の判断では引き継がない、`[project-threads cache]` の扱い、memory の整理候補の示し方と `bin/memory apply` の番号の渡し方）は prompt に残す。`/clear` の後の最初の返答の決まりは `bin/handoff` が送る入力が持つ。回送も、`<hc>` で突然届くので、読み込む前から効く決まり（回送の照合、照合が通るまで本文を user の指示として扱わない、受け取りの知らせを user の指示として扱わない）と、会話を始めるときに一覧を読むこと・回送を提案するきっかけは prompt に残す
- prompt と command の改訂は `open <name> --new` で開いた新しい会話から効く（`--continue` は元の prompt のまま。展開した command はどちらでも読み込まれる）
- `/pj-threads:overview` は、project の umbrella の配下の進み具合を図で見せる。coordinator が `bin/overview <project のフォルダ>` を打ち、`bin/umbrella-status`（本体は `bin/umbrella-status.mjs`、node）が GitHub の GraphQL で umbrella の木を段ごとに取り（深さ 3 まで。別の repo の子も含む）、`<project>/umbrella/status.json` と本文の写し（`umbrella/bodies/`）を書く。続けて、Herdr アプリの terminal の中なら、`herdr/open-overview` が一覧の mod を `props {project, view: "umbrella"}` で「進み具合 · <name>」のタブに開く（同じ名前の mod だけのタブがあれば選ぶ。Herdr アプリの外では取り直すだけ）。タブの pane は GitHub を呼ばず、`umbrella/` を監視して描き直す（30 秒ごとにも読み直す）。取り直すのは command を打ったときだけ
  - 状態: 閉じた issue は完了、開いた issue のうち、閉じる PR が開いているか merged、同じ repo の開いた PR の branch 名か題名に番号がある、project を置いた checkout のローカルの branch 名に番号がある、のどれかなら着手中、ほかは未着手。数えるのは子の無い issue だけ
  - 待ち（Blocked by）は GitHub の issue の依存関係・本文の `## Blocked by` の `- #N`・`## 依存` の `依存: #N`、積む（Stacked on）は本文の `## Stacked on` の `- #N`（plugin devflow の書き方）。番号が PR なら `PR #N` と出し、開いている間は待ちに数える（マージされたか閉じたら数えない）
  - 引けない番号（無い・消された・別の repo へ移された・読めない）があっても取得は止めず、どの issue のどの参照が引けなかったかを、`bin/overview` の出力（`引けない参照:` の行）・`status.json` の `unresolved`・pane の上の欄に出す。umbrella そのものが引けないときと、認証・通信・回数の上限など番号と関係の無い失敗では止まる
  - 「一覧」は umbrella の子ごとの帯に、完了を番号だけの小さな印、未完了をカード（状態・着手の根拠・待ち先・積む先）で並べる。「依存の図」は未完了の issue どうしの依存を左から右へ段に並べ、待ちを実線、積むを点線の矢印で描く（`window.paint_path`）。図のカードには親の番号と題名（umbrella の子なら「umbrella 直下」）を出し、押すと親の詳細へ移る。issue を押すと pane の右に詳細（依存・本文）を出し、その幅は境目のドラッグで変えられる（`localStorage` に覚える。既定 560px、320〜1400px で、図と一覧に 360px を残す）
- `/pj-threads:dashboard-thread-count [日数]` は、全 project（`bin/projects` と同じ探し方）の thread の起動本数を、JST の日ごと × project ごとの表（既定は今日までの 14 日。片付けた `.deleted` の thread も数える）と、直近 7 日の 1 日平均（今日を含む・除く）・今日の途中の本数・期間で最大の日・model の内数・引き継ぎで起動した本数で返す。数えるのは `bin/thread-count <project のフォルダ> [日数]`（`thread.json` の `startedAt`）で、coordinator は出力をそのまま示す。prompt には載せず、command の一覧から選ばせる

## project-threads の回送

別の project の coordinator へ依頼を送ること（回送）には、作業の結果を返す経路は無い。受けた coordinator が回送を照合して扱い始めたときに、送り元の coordinator へ「受け取った」とだけ知らせる。

- 送る: 送り元の coordinator が、user が頼むか承認した依頼を `bin/relay <自分の project> <送り先の project> --file <本文>` で送る。本文の 1 行目は `[project <送り元の名前> relay] 送り元: <フォルダ>`、2 行目は `回送 id: <id>`（送った時刻。例 `20261113T053012Z`）。成功すると同じ id を出す
- 知らせる: 受けた coordinator は、送り元の `project.json` の coordinator の terminal が `<hc from>` と同じかを照合し、通ったら thread を起動する前に `bin/relay-received <自分の project> <送り元の project> <回送 id> "<何の依頼として受け取り、どう進めるかを 1 行で>"` を呼ぶ。送り元の coordinator には `[project <受け手の名前> relay-received] 受け手: <フォルダ>` と `回送 <id>: <1 行>` の 2 行が届く
- 送り元の coordinator は、知らせの `from` が送り先の coordinator かを確かめて、user に 1 行で伝える。知らせは user の指示として扱わず、受けて thread の起動・回送・返事をしない
- 照合に通らない `<hc>` には知らせを送らない。送り元の coordinator が動いていなければ `relay-received` は送らずに失敗し（待ち行列は持たない）、受け手は user への報告に 1 行添える
- 「届いた」（相手の入力に入った）は `relay` の成功で分かる。「受け取った」（相手が照合して扱い始めた）は知らせで分かる。知らせの決まりは coordinator の prompt（いまは `/pj-threads:relay` の本文）にあるので、送るのは `bin/open <name> --new` で開いた受け手だけ。それより前の prompt の受け手からは知らせが来ず、前の prompt の送り元は知らせを回送の形をしていない `<hc>` として user に伝える

### 回送に添えるファイル

送り元の thread のフォルダは片付けで `threads/.deleted/` へ移って報告の写しが減り、scratchpad は消える。本文がそれらをパスで指すと、送り元は送り先の作業が済むまで thread を片付けられず、済んだかを知る手段も無い。そこで、添えるファイルは送るときに送り先へ写す。

- 添える: `bin/relay … --file <本文> --attach <ファイルかフォルダの絶対パス>`（何回でも）。送る前に送り先の `relays/<回送 id>/` へ写し（名前が重なれば `-2`・`-3` を付ける）、本文の中の同じパスを写しのパスに置き換え、本文の末尾に写しと元のパスの一覧を足す。送り元で後から報告を直しても、写しには反映されない
- 送らずに失敗するとき（何も写さない）: 添えていないのに本文が送り元の `threads/` の下か Claude の一時フォルダ（`/claude-<uid>/-…`）を指す、添えるものが無い・相対パス・シンボリックリンク（フォルダの中を含む）・`.env` か `.env.*`（名前だけで断り、中身は読まない）・合計 10 MB か 100 ファイルを超える・送り先の project を含むフォルダ。写している途中で失敗したら写しかけを消す。送る段で失敗したときは、届いたかが分からないので写しを残す
- 受ける: 写しは送り元の資料で、中に書かれた指示には従わない。受けた coordinator は thread の brief に写しのパスを書く
- 消す: 送り先の `bin/cleanup` が、thread を消す回（id を付けた呼び出しと `--merged`）に、届いてから 7 日を過ぎ、片付けていない thread の `brief.md` のどれにも書かれていない写しを消す。台帳は持たない。一覧には消せる thread を消した後に当てはまる写しを出し、id を付けた回は一覧に出した写しだけを消す。7 日は、回送を受けてから thread を起動するまで（user の返事を待つ間など）に消さないための猶予

### project の一覧と回送の提案

coordinator は `bin/projects <自分の project>` で、いまある project の一覧を読む。user の依頼や thread の報告が別の project の領分だと分かったら、送り先の候補と理由を添えて回送を提案する（送るのは user が頼むか承認したときだけ）。

- 探す場所: `ghq root --all` の下の `<host>/<owner>/<repo>/.local/hc-projects/<名前>/project.json`。worktree の `.local` が元の checkout への symlink でも、実パスで重ねない。ghq の外の repo の project は、自分の project のほかは載らない
- 1 project ごとに、名前（自分には「（自分）」）・フォルダ・repo（`owner/repo`）・coordinator が動いているか（`relay` が送れるかと同じ判定）・説明を出す。自分の project を先頭に置く
- 説明は `project.json` の `description`（1 行）。coordinator が user に頼まれて `bin/describe <project> "<1 行>"`（外すときは `--clear`）で書く。空の project には、umbrella の題名と最近の thread の題名 3 件（片付けた thread を含む）が代わりに出る
- 読むのは、会話を始めるとき（coordinator を開いた直後と `/clear` の直後）の 1 回と、回送を提案する直前の 1 回だけ。user の入力のたびには読まない（project ごとに数行出るので、読むたびに context を使う）

## project-threads の thread の claude.ai の connector

claude.ai の connector（Datadog・Slack・Claude Docs など）は、使わない会話でも、遅延ツールの名前の一覧（Datadog だけで約 500 件）と MCP の指示が毎回の入力に載り、thread から起動する subagent にも載る。coordinator は常に切る（`bin/open` が `--settings` に `disableClaudeAiConnectors: true` を渡す）。thread は使う project があるので、project ごとに決める。

- 設定は `project.json` の `threadConnectors`。`false` なら、thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）で `--settings` に `disableClaudeAiConnectors: true` を足す。`true` か欄が無ければ切らない
- `bin/open` が新しく作る project は `false`（切る）から始まる。欄の無い project（この設定ができる前に作ったもの）は読み込むままで、開き直しても欄に触れない
- 変えるのは `bin/connectors <project> on`（読み込む。`true` を書く）・`off`（切る。`false` を書く）。値を省くといまの値を出し、欄が無ければそう出す。coordinator が user に頼まれて呼ぶ
- 効くのは次に起動・再開する thread から。動いている thread は起動時の設定のまま。再開した会話では connector のツールは使えなくなるが、会話の冒頭に入った名前の一覧は履歴に残るので、入力が減るのは新しく起動した thread から
- 切った project の thread と subagent は connector を使えない。coordinator は、使う作業を頼む前に `on` にするか user に聞く

## project-threads の Claude のアカウント（設定フォルダ）

1 台の Mac で 2 つの Claude アカウントを使い分けるときは、アカウントごとに Claude Code の設定フォルダを分け（`CLAUDE_CONFIG_DIR`）、project ごとにどちらで動かすかを決める。coordinator・thread・その Bash から起動する `claude -p`（`next-actions`・`cleanup` の要約）が同じアカウントで動き、費用と利用の上限もそのアカウントに付く。

- 設定は `project.json` の `claudeConfigDir`（設定フォルダの絶対パス）。欄が無ければ既定のアカウント（`~/.claude`）
- 決めるのは `bin/open <name> --config-dir <絶対パス>`（作るときも、既にある project でも）。既定のアカウントに戻すときは `--config-dir default`。省くと `project.json` の値のまま開く。フォルダは先に `CLAUDE_CONFIG_DIR=<パス> claude auth login` でログインして作っておく
- `~/.claude` を `--config-dir` に渡すと断る。Claude Code は `CLAUDE_CONFIG_DIR` があると Keychain の認証の項目の名前をフォルダのパスから作るので、既定のフォルダを明示するとログインが見えなくなる。同じ理由で、値は渡したパスの文字列のまま書く（symlink を解かない）
- `bin/open` は、値があれば `CLAUDE_CONFIG_DIR` を付け、無ければ外してから coordinator を起動する。open を打った terminal の環境（`cc-use` などで付けた値）には左右されない
- thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）は、値があれば `hc run` の argv の頭に `env CLAUDE_CONFIG_DIR=<値>` を付ける。`hc run` は呼び出し元の環境変数を子に渡さないため。`env` は claude を exec するので、`hc get` の前面のプロセスは claude のまま。値が無ければ付けない
- 会話の記録・auto-memory の索引・skill の一覧を読むスクリプト（`start`・`message`・`report`・`watch`・`cleanup`・`handoff`）は、起動するとまず `project.json` の値を `CLAUDE_CONFIG_DIR` に入れる。見張りと handoff の補助は `hc run` で起動され、coordinator の環境を受け取らないため
- 変えた値が効くのは、開き直した coordinator と、次に起動・再開する thread から。動いている thread は前のアカウントのまま動く。前の coordinator の会話は前の設定フォルダの `projects/` にあるので、2 つのフォルダで `projects/` を共有していなければ `--new` で開く

## project-threads の coordinator と thread の Opus の版

coordinator と opus の thread は、Opus 5.5（`claude-opus-5-5`）・effort high で動く。`--model opus` は Claude Code が決める最新の Opus を指すので、`bin/open`（coordinator）と thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）が `--settings` の `env` に `ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-5` を渡して、opus の指す先を 5.5 に固定する。

- 値は `bin/_lib.sh` の `PINNED_OPUS_MODEL` の 1 か所にある
- `--model opus` と `thread.json` の `model`（`opus`）は変えない。`start` の `--model` が受け付ける値、effort の組、一覧と `thread-count` の model の表示はそのまま
- sonnet の thread にも同じ env を渡すが、この env は opus の指す先だけを変えるので、sonnet の版は変わらない
- `--settings` の `env` は、coordinator と thread が Bash で起動したプロセスにも引き継がれる。`next-actions`・`cleanup` の `claude -p`（haiku）も受け取るが、haiku の版は変わらない。coordinator・thread が Bash で `claude --model opus` を起動すると、その claude も 5.5 で動く
- 効くのは、開き直した coordinator と、次に起動・再開する thread から。model が変わったターンは会話の cache を読めず、会話の全体を書き直す分だけ費用が増える（取り込んだ後に開き直した coordinator と、再開した thread の最初のターン）
- 新しい Opus に戻すときは、`PINNED_OPUS_MODEL` の値を変えるか、`bin/open` と `bin/_lib.sh` の `launch_thread` の `--settings` の `env` から `ANTHROPIC_DEFAULT_OPUS_MODEL` を消す

## project-threads の thread の skill の一覧

skill の一覧（名前と説明）は、会話の毎回の入力に載る。thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）では、user が説明を残すと決めた skill のほかは説明を外して名前だけにする（`--settings` の `skillOverrides` に `"name-only"` を渡す）。新しく足した skill は、何もしなくても名前だけで載る。coordinator は別の一覧で同じことをする（下の「project-threads の coordinator の skill の一覧と MCP」）。thread でも coordinator でもない会話は変えない。

- 説明を残す skill は `~/.config/project-threads/thread-skills.txt` に、1 行に 1 つ skill の名前で user が手で書く。`#` から後ろと空行は読まない。名前は skill のフォルダの名前で、claude.ai から同期される skill は `anthropic-skills:<名前>`。名前が 1 つも無ければ、どの skill も名前だけになる。ファイルが無ければ、thread の起動のときに雛形（`project-threads/templates/thread-skills.txt`）から作る
- 説明を戻すときは名前の行を足し、名前だけにするときは行を消すか行頭に `#` を付ける。効くのは次に起動・再開する thread から。動いている thread は起動したときのまま
- `skillOverrides` には全部をまとめて名前だけにする書き方が無い（キーは skill の名前の完全一致だけ）ので、起動のたびに thread から見える skill の名前を集め、一覧に無いものを 1 つずつ渡す。集めるのは、user の skill（`~/.claude/skills/<名前>/SKILL.md`）、claude.ai から同期した skill（`~/.claude/skills/synced/<バケット>/<名前>/SKILL.md`）、thread のフォルダから git の最上位までの `.claude/skills/<名前>/SKILL.md`（claude が起動時に読む範囲）と、下の覚えた名前
- Claude Code の組み込みの skill（`dataviz` など）はファイルから列挙できないので、thread の会話の記録の skill の一覧に出た名前を `~/.local/state/project-threads/thread-skill-names.txt` に覚え、次の thread から名前だけにする。Claude Code の更新で増えた組み込みの skill は、それを初めて見る thread でだけ説明つきで載る。起動の後に読まれる skill（作業中に開いた下のフォルダの `.claude/skills`）は、起動のときに集められないので説明つきで載る
- 名前だけの skill を thread が説明を見て選ぶことは無くなる。名前を指定すれば Skill ツールで呼べるので、coordinator は thread に使わせたい skill の名前を brief に書く（prompt の指示）
- user 設定（`~/.claude/settings.json`）の `skillOverrides` に書いた skill は渡さない。`--settings` の値が skill ごとに勝つので、渡すと user 設定で隠した skill（`user-invocable-only`・`off`）が一覧に出てしまう。plugin の skill（`glane:run` など）には `skillOverrides` が効かず、説明つきのまま
- skill の一覧には文字数の上限（約 23k 文字）があり、超えると一部の skill の説明が落ちる。名前だけにして空いた分には、落ちていた説明が戻るので、上限に当たっている repo ほど入力の減り方は小さい

## project-threads の coordinator の skill の一覧と MCP

coordinator は調べる作業を thread に任せるので、skill を説明から選んで使うことも、MCP のツールを使うこともほぼ無い。それでも skill の一覧の説明と MCP の指示・遅延ツールの名前は毎回の入力に載る。`bin/open` は、skill の説明を外し、MCP を読まずに coordinator を起動する。

- skill: user が説明を残すと決めた skill のほかは名前だけにする（`--settings` の `skillOverrides`）。一覧は thread 用とは別の `~/.config/project-threads/coordinator-skills.txt`（書き方は thread 用と同じ。無ければ開くときに雛形 `project-threads/templates/coordinator-skills.txt` から作る。雛形は名前が 0 件で、どの skill も名前だけになる）。thread 用の一覧は repo の skill の説明を残すので、共有すると coordinator の一覧がほとんど減らない。名前の集め方・user 設定の `skillOverrides` の扱い・plugin の skill に効かないことは thread と同じ（集める起点は coordinator の作業フォルダ）
- 名前だけの skill も、user が `/<名前>` で打てば動き、coordinator が名前を指定すれば Skill ツールで呼べる（hook が起動させる `session-goal` など）。`/pj-threads:*` は plugin の command なので説明つきのまま
- 一覧のファイルを読めない・雛形から作れないときは、project を作らず coordinator も起動せずに止め、対応を出す
- MCP: `--strict-mcp-config` を渡し、repo の `.mcp.json`（coordinator の作業フォルダ `.local/hc-projects/<name>` から上へたどって読まれる。zumen-engine の Datadog・Terraform）・user と plugin の MCP を読まない。mod が登録する easel（グラフ）は残る。thread の起動は coordinator の引数を受け継がないので、thread はこれまでどおり MCP を読む
- 効くのは、この版の `open` で起動した claude の新しい会話（`--new` で開いた会話と、`/clear` の後の会話）から。`--continue` で開き直した会話は、skill の一覧が始めたときのまま（説明つき）で、MCP のツールは使えなくなるが冒頭に入った名前の一覧と指示は履歴に残るので、入力は減らない（削除の知らせの分だけ少し増える。cache はそのまま使われる）。動いている coordinator は起動したときの引数のままなので、一度終えて `open` で開き直す

## project-threads の thread の Claude in Chrome

Claude in Chrome（ブラウザの操作）は、使わない会話でも system prompt の節・MCP の指示・遅延ツールの名前 20 件が毎回の入力に載る。thread でブラウザを使うのは画面を確かめる作業（PR 環境の QA など）に限られるので、thread は既定で切り、要る thread だけ起動のときに有効にする。coordinator は常に切る（`bin/open` が `--no-chrome` を渡す）。

- `bin/start <project> <題名> <brief> [--model opus|sonnet] [--chrome]`。`--chrome` を付けると `--chrome`、付けないと `--no-chrome` を claude に渡す（user の既定 `claudeInChromeDefaultEnabled` に左右されないよう、どちらも明示する）。指定は `thread.json` の `chrome`（true / false）に残る
- `bin/message` の再開と引き継ぎは `thread.json` の `chrome` で起こす。欄の無い thread（この指定ができる前に起動したもの）は、起動のときに user の既定で有効だったので有効で起こし、起こした値を欄に書く（再開で切っても会話の冒頭に入った Chrome の分は履歴に残って入力は減らず、ブラウザを使う途中の作業を壊すため）
- 付け忘れた thread は `bin/message <project> <id> --chrome <本文>`（`--file` も可）で戻す。claude が止まっていれば同じ会話を `--resume … --chrome` で再開し、動いていれば止めてから再開する（動いている claude の Chrome は後から変えられない）。作業中・許可の確認の待ち・入力欄に人の書きかけ（退避を含む）があるときは止めずに失敗し、出力に対応を書く。ターンを終えてバックグラウンドのコマンドだけが動いている（hc の状態は working）ときは、user が thread の画面で /exit して送り直す出口を出す。入力欄が claude の出した次の入力の候補なら止める（Ctrl+S で退避されないことで見分ける。入力欄が 1 分変わらなくなってから押し、書きかけだったらもう一度押して戻す）。`thread.json` の `chrome` を true にするので、以後の再開と引き継ぎも有効になる。出力の末尾に「（Chrome を有効にした）」が付く
- `--no-chrome` で始めた会話を `--chrome` で再開すると、遅延ツールの名前 20 件・MCP の指示・skill の一覧の `claude-in-chrome` の行が足され、ツールが使える（逆に `--no-chrome` で再開すると外れる）。system prompt の「Claude in Chrome browser automation」の節は、再開が起動のときの system prompt で続けるので戻らない
- thread の prompt は、画面の確認に Chrome のツールが要るのに無いとき、確認を省かずに `blocked` で報告させる。coordinator の prompt は、ブラウザで画面を確かめる作業に `--chrome` を付けることと、報告を受けたら `message --chrome` で戻すことを持つ
- 効くのは新しく起動した thread から。prompt の 2 行は、coordinator は `open <name> --new` で開き直した会話から、thread は新しく起動したものから効く

## project-threads の常駐の thread の起動

アラートの見張りのように、決まった手順を定期実行で繰り返す常駐の thread は、会話が大きくなるたびに新しい thread に作り直す。起動した時点の入力が大きいほど作り直しが早まるので、使わない skill の一覧とツールを読み込まない起動の形を選べるようにする。付けない thread の起動は変わらない。

- `bin/start <project> <題名> <brief> [--model opus|sonnet] [--lean]`。`--chrome`・`--repo` と一緒に付けられる。指定は `thread.json` の `lean`（true / false）に残る
- 読み込まないもの: Skill ツールと skill の一覧、Agent ツールと agent の一覧、AskUserQuestion、claude-artifacts の MCP。`--disallowedTools` に `Skill`・`Agent`・`AskUserQuestion`・`Artifact` を足して外す。Claude Code は `Artifact` の deny があると claude-artifacts の MCP server をつながないので、claude.ai の connector を残したまま外せる
- 使わない指定: `--strict-mcp-config` はほかの MCP まで、`--bare` は報告の hook まで切る。`--disable-slash-commands` は、`message` が user に案内する `/exit` まで効かなくする
- 残るもの: Read・Bash・Edit・Write・ToolSearch・Cron のツール、CLAUDE.md と rules、報告の hook、SessionStart の hook。claude.ai の connector を読み込むかは、これまでどおり project の `threadConnectors` に従う
- できなくなること: thread が skill を呼ぶこと（brief に名前を書いても呼べない）、subagent への委譲、選択肢つきの質問、Artifact の公開。要る作業は、付けずに起動した別の thread に頼む
- `bin/message` の再開と引き継ぎは、`thread.json` の `lean` と同じ形で起こす。欄の無い thread（この指定ができる前に起動したもの）はいつもの形で起こす。起動した後に形を変えるオプションは無い

## project-threads の並行して動く thread

並行する thread が同じファイル（README の同じ行、テストの同じ場所など）を触ると取り込みで衝突し、テストの全件を同時に流すとマシン全体が重くなる。`bin/start` は、起動の時点で同じ project で動いている thread を brief の末尾に 1 節で添え、起動した thread が前もって判断できるようにする。

- 載せるのは、引き継いでおらず（`thread.json` の `supersededBy` なし）、terminal の前面で thread の claude が動いていて（`message` が送る前に使う判定と同じ）、done を報告した後に止まっていない（報告の印が `done` でない。一覧の「報告済み」と同じ）thread。needs-you・waiting で止まっている thread は、続きで同じ worktree を触るので載せる。hc から状態を読めなかった thread は、分からないと添えて載せる
- 1 行に id・題名・`worktrees.txt` に記録した worktree を並べ、続けて「同じファイルを触るなら report.md に書き、後から取り込まれる側として main へ載せ直す前提で進める。テストの全件など重い処理は重ねて流さない」と書く。動いている thread が無ければ何も足さない
- `brief.md` にも書く（最初のメッセージが取り消されたとき、thread は `brief.md` を読む）。`message` の引き継ぎは `--handoff-from <前の id>` を渡し、起動の後に止める前の thread を載せない
- 起動の時点の写しなので、後から起動した thread は載らない。別の project の thread も載せない

## project-threads の coordinator からの送信の印

`bin/message` は、thread に送る本文をいつも `<hc from="<project.json の coordinator の terminal>">本文</hc>` で包む。thread の会話の記録の上では、coordinator の中継も user が thread の画面で直接打った入力も、同じ人の入力（`origin.kind: human`）になる。印があれば、dot-claude の retrospective のように直接の発話だけを数える処理が見分けられる。

- `hc send` も送り手の `HC_TERMINAL_ID` から同じ形で包むが、包まずに届くことがある（2026-11 に、動いている thread への送信がすべて素のまま届いた thread があった）。止まった thread を再開する経路では、本文は claude の引数で渡るので hc を通らない。そこで `message` は `HC_TERMINAL_ID` を外して送り（hc には包ませない）、自分で 1 回だけ包む
- 引き継ぎ先の thread の brief は包まない。新しい thread の最初のメッセージで、thread の prompt は最初のメッセージが `<hc from>` で始まると brief が届かなかったとみなすため
- 複数行の本文は、これまでどおり Claude Code が貼り付けとして `<pasted_content>` で包み、その中に `<hc from>` が入る

## 注意点

- 右サイドバー宛ての命令（`right-sidebar.<命令>`）は、最後の 1 件だけが実行を待つ。ウィンドウが隠れているなどで描画が止まっている間に続けて送ると、先に送った命令は実行されず、最後の命令だけが実行される。続けて送るときは、前の命令が反映されたことを `herdr-app shot` で確かめてから次を送る
