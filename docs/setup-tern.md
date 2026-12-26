# Tern で local projects を使う

この文書は、Tern の上で local projects を入れて、project を開くまでの手順と、Herdr で使う形との差を書く。
Tern で使う形では、coordinator も thread も Tern の pane で動き、Tern のシェルで `pj open` すると coordinator の右に thread の一覧が並ぶ。
`hc`（Herdr の terminal を動かす CLI）と Herdr アプリは要らない。
Herdr で使う形の手順は [Herdr で local projects を使う](setup-herdr.md) にある。

## Tern で動くもの

terminal を扱う実装（host）は中核（`core/`）の外にあり、hc 版は `host/src/herdr/`、Tern 版は `host/src/tern/` に置いている（#13、#163、#164、#156）。
`pj open` は開いた terminal から host を選んで project.json の `host` に記録し、ほかのコマンドはその記録で host を選ぶ（仕組みは [host](reference/host.md)）。
Tern 版で動くものは次のとおりで、決めたことは #15 の本文にある。

- project を開く: Tern のシェルで `pj open <名前>` を打つと、その pane で coordinator が動き、右に thread の一覧（terminal の一覧、TUI）が開く（#161）。手順は下の「Tern での開き方」
- thread を動かす: thread は coordinator のセッションに起動し、すぐタブから外して退避中（park）にする。プログラムは動いたままで、見張りもブロックを作らずに裏のプロセスで動く（#157）
- thread へ送る: 許可待ちの thread には送らず、coordinator の入力欄に書きかけがあれば待ってから退避して送る（#158）。どちらも host によらず中核の送る関数がする
- 一覧を読み直す: `pj ls --watch` が Tern の events から pane の変化を受ける（#159）
- thread の終了と許可待ちを知らせる: Tern は hc と違って thread の終了と許可待ちを coordinator に自分で知らせないので、見張り（`watch`）が 60 秒ごとに thread の様子を読んで知らせる（#160）。claude が終わった thread には `[thread <id> exited]`、許可の確認や質問で止まった thread には `[thread <id> blocked]` を 1 回の許可待ちに 1 回送る。片付け（`cleanup`）と引き継ぎ（`message`）で local projects が止めた thread の終了は知らせない
- thread の画面を開き、隠す: 一覧の行から thread のタブを出し、`x` か `pj hide` でタブから外す（#161）
- 一覧のプラグイン: Tern のブロックに一覧を出し、質問に回答欄から答えを送る（#165）。Tern で開いた project も hc で開いた project も出せて、行から thread の画面を開ける（#161）。使い方は下の「一覧のプラグイン（tern-plugin）」

## Herdr で使う形との差

| 項目 | Tern での振る舞い |
|---|---|
| 終了と許可待ちの知らせ | 見張りが知らせるので、見張りの周期（60 秒）の分まで遅れる。周期の間に始まって終わった許可待ちは知らせない。coordinator を開き直すと、続いている許可待ちをもう 1 回知らせる |
| coordinator の隣の一覧 | terminal の一覧（TUI）が開く。Herdr アプリの一覧の mod と同じ見た目の一覧は、一覧のプラグインのブロックとして手で開く（CLI からブロックを開く手段が無いので、`pj open` は並べない） |
| thread の画面 | 一覧の pane には出ず、coordinator のセッションのタブに出る |
| 報告の印 | thread の terminal に報告の印を付けない。一覧は thread のフォルダの報告の印のファイルの変化で読み直す（#159） |
| umbrella の進み具合の図（`/pj:overview`） | Herdr の描画を使うので Tern では開かず、「この host（tern）では進み具合のタブを開きません」と取り直した結果のファイル（`<project のフォルダ>/umbrella/status.json`）を出す（#15 の本文の「分かっている差」） |

## 入れる手順

1. [Herdr で local projects を使う](setup-herdr.md) の「要るもの」のうち、Herdr アプリと `hc` を除くもの（Claude Code、Bun、node、pnpm、`jq`、`git`、`gh`）を入れる。node、Bun、pnpm の版は repo の直下の `package.json` の `devEngines` で決まる
2. 同じ文書の「入れる手順」の 1（repo を置く）、2（入口の `pj`）、4（決まりのファイル。任意）をする
3. terminal の一覧（TUI）の依存を入れる（`pnpm -C tui install`）。Tern では `pj open` が coordinator の右にこの TUI を開くので、Herdr の形と違って任意ではない
4. Tern を入れる。Tern の版は、#15 とその子（#160、#161）の実機の確かめと #165 のプラグインの確かめが 1.0.4 で、#32 の試しが 1.0.2
5. 一覧のプラグインを入れる（任意。下の「一覧のプラグイン（tern-plugin）」の「入れ方」）

## Tern での開き方

- `pj open <名前>`: Tern のシェル（環境変数 `TERN_PANE` がある pane）で、project を置きたい repo の中から打つ。coordinator がその pane で動き、その右に一覧の TUI（`tui/`）が開く（`tern split`）。フォーカスは coordinator に戻る。project.json の `host` は `tern` になる。開き直すと前の一覧を閉じてから開く。一覧を開けなくても coordinator は起動する（理由は open の出力に出る）。project の置き場、`--new`、ほかの pane で同じ project の coordinator が動いているときの振る舞いは Herdr の形と同じで、[Herdr で local projects を使う](setup-herdr.md) の「project を開く」にある
- 一覧から thread を開く: TUI の一覧で行を選んで `Enter`（質問のある行は質問の画面）。thread の画面は一覧の pane には出ず、退避中（park）の thread は coordinator のセッションの末尾のタブに戻ってウィンドウにそのタブが出る。すでにタブにある thread はそのタブに切り替わる。`pj attach <project のフォルダ> <id>` でも同じ
- 隠す: TUI の一覧の `x`、または `pj hide <project のフォルダ> <id>` で、thread をタブから外して退避中に戻す（プログラムは動いたまま）。hc で開いた project では「この host（hc）では thread の画面を隠しません」と出る
- プラグインの一覧から開く: 下の「一覧のプラグイン（tern-plugin）」の行の押し方。thread の画面を開く行は、新しいタブで `pj attach` が走る（Tern で動く thread なら退避中の thread のタブを出してそのタブは閉じ、hc で動く thread ならそのタブで `hc attach` が動く）
- ウィンドウが 2 つ以上のとき: tern のコマンドは 1 つのウィンドウのセッションだけを見る。`pj open` は coordinator の pane のウィンドウのキー（`TERN_WINDOW_KEY`）を project.json の `hostPlace` に記録し、その project の操作（`pj ls`・一覧・`pj attach`・`pj hide`・thread の起動・停止など）はどこから呼んでもそのウィンドウに当たる。ウィンドウを閉じて記録したキーのウィンドウが無くなると、その project の tern のコマンドは `no window has key …` で失敗し、別のウィンドウで打った `pj open` も、記録したウィンドウが無いことと tern の理由を出して断る（前の coordinator が動いているかを確かめられないため）。そのときは project.json から `hostPlace` を消してから、project を開くウィンドウで `pj open` し直す。ウィンドウを閉じた後も前の coordinator が Tern の中に残って動き続けるかは確かめていない（残っていると、開き直した coordinator と 2 つになる）

## 一覧のプラグイン（tern-plugin）

[tern-plugin](../tern-plugin/) は、local projects の一覧を Tern の中に出すプラグイン（Luau）。1 つのブロックの中で、一覧の画面と詳細の画面を切り替える（Herdr の一覧の mod と同じく、別の pane は開かない）。一覧の画面には一番上の行・umbrella・4 つのタブ（要対応・作業中・待ち・対応完了）と件数・選んだタブの thread の行を並べる。一番上の行は、一覧と詳細のどちらの画面でも「Threads · <project のフォルダの名前>」、質問のある thread があれば「質問 <その数>」、thread の数を出し、「質問 N」を押すと要対応のタブの一覧の画面に戻る（Herdr の一覧の mod の方針の欄は `pj ls --json` に無いので出さない）。見出し（`group`）は「● <見出し> <件数>」で、● を見出しの色で塗る（Herdr の一覧の mod の見出しの色を意味の同じ Tern の theme の色にしたもの。許可待ち・エラー・あなた待ち・行き詰まりは赤、作業中・待機中は琥珀色、未報告は info の色、報告済みは緑、停止は控えめな色）。行は 2 行に揃え、1 行目に id・「質問」（質問が無く、thread の報告から coordinator が質問を書くまでの行は目立たない色の「質問を準備中」。`pj ls --json` の `questionPending`）・題名と、右端に「model · 文脈の量 · 経過時間」（経過時間は最後の報告か、無ければ起動から。30 秒ごとに描き直す）、2 行目に質問の一言か報告の要約を出し、はみ出す分は切る（全文は詳細の画面で読む）。止まった（terminal の無い）thread の題名は控えめな色にする。行と行の間には線を引く。詳細の画面には「← 一覧」と id・題名、質問（`question.md` の Markdown）を並べ、下に回答欄（選択肢のボタンと文の入力欄）を出す。推奨の選択肢の印は、どれが推奨かが `pj ls --json` に無いので出さない。質問の無い行で開いた詳細の画面には、回答欄を出さずに報告の要約（`pj ls --json` の `summary`）を出す。質問から開いた thread の質問が回答済みになったら、回答欄の代わりに「質問は回答済みになりました（threads/<id>/questions/ に残っています）」を出し、thread が一覧から消えたら一覧の画面に戻る。Luau は中核の `state.js`・`answer.js` を使えないので、中核が判定まで済ませた `pj ls <project> --json --watch` をそのまま描き（並べ替え・絞り込みをしない。見出しは `group` が変わるところに置く）、答えは回答欄の文をそのまま `pj answer <project> <id> --value <文>` に渡す（送る 1 行は中核が組む）。プラグインが起こすのはこの 2 つだけで、hc・Herdr・Tern の CLI と thread のファイル・`project.json` の中身には触らない。thread の画面を開く行は、ブロックがタブを開けず、ブロックのプロセスに tty が無いので、ブロックが `tern-local-projects:attach?project=<符号化した project のフォルダ>&id=<id>` を開き、window 側（`window.luau` の `tern.route.link`）がこの URL だけを受けて、新しいタブで `pj attach <project> <id>` を走らせる。`pj` は repo の `core/src/bin/pj` を、link した元のフォルダ（`tern.plugin.dir`）からの相対パスで呼ぶ。回答欄の先頭に選択肢の記号を入れる処理だけは `answer.js` の `withChoice` を `host.luau` に写してある（写しがずれても下書きの見た目が変わるだけで、送る 1 行は変わらない）。

- 入れ方: `tern plugin link <この repo の main の checkout>/tern-plugin`。`tern plugin list` にエラーなく `local-projects` が出ることを確かめる。link はフォルダをそのまま使うので、main を pull すれば daemon がプラグインを読み直す
- 開き方: project のフォルダ（`.local/local-projects/<名前>/` とその中）を作業フォルダにしたシェルにフォーカスを置き、パレットで「local projects の一覧を開く」を選ぶ。その pane の隣に一覧のブロックが開く。ブロックは作業フォルダから親へたどり、`project.json` のあるフォルダを project とする。見つからなければ、どのフォルダからたどったかをブロックに出す。パレットの「New … block」の行は出さない
- 一覧の画面のキー: `↑↓`（`j` `k`）で行、`←→`（`h` `l`・`Tab`）か `1`〜`4` でタブ、`Enter` で行を押す（下の「行の押し方」）。選択肢の記号（`A`〜`Z`、小文字も可。ただし小文字の `h` `j` `k` `l` は行とタブを動かす）で、詳細の画面を開いて回答欄の先頭に `A。` を入れる。タブはクリックでも選べる
- 行の押し方（クリックと `Enter`）: Herdr アプリの一覧と同じく、`pj ls --json` の `opensDetail` で分ける。見出しが「あなた待ち」「行き詰まり」の行と terminal の無い行は詳細の画面（質問があれば回答欄へ、無ければ報告の要約）。ほか（許可待ち・エラー・作業中など）は、質問があっても thread の画面を新しいタブで開く。`opensDetail` の無い古い `pj ls` では、質問のある行は詳細の画面、質問の無い行は選ぶだけ。押した行は選ばれる
- 詳細の画面のキー: `Esc` か「← 一覧」で一覧の画面に戻る。回答欄の書きかけは残り、同じ thread を開き直すと戻る（回答欄は 1 つなので、別の thread を開くと空になる）。回答欄にフォーカスが無いとき（回答済みになった後など）は、`Esc` で一覧へ、質問があれば `Enter` で回答欄へ移る。選択肢のボタンは、回答欄の先頭に `A。` を入れて回答欄へ移る（先頭に別の記号があれば置き換え、補足は残す）
- 回答欄のキー: 文字の入力・貼り付け・`Backspace`・`←→`・`Home` `End`（今の行の頭と末尾）、`Enter` で送る、`Shift+Enter` で改行、`Esc` で一覧の画面へ戻る（TUI と違い、Tern のチャットの入力欄に合わせて Enter で送る）。回答欄は空でも 3 行の高さで出し、打った行に合わせて 12 行まで伸びる。送っている間は回答欄を打てず「送信中…」を出す（待ちの上限は 150 秒）。送れたら詳細の画面に残ったまま回答欄を空にして「<id> への答えを coordinator に送りました」を、送れなければ文を残して `pj answer` の理由を画面の上に出す。回答欄が空なら送らない
- タブの見た目: Herdr アプリの一覧の mod のタブに合わせる。色はタブごとに、中核の `state.js` の `TAB_COLOR` と意味の同じ Tern の theme の状態の色にする（要対応は赤、作業中と待ちは琥珀色、対応完了は緑。Tern の theme に Herdr と同じ色は無いので、作業中と待ちは Herdr の黄と違う色になる）。字は本文より大きい太字（UI の字の大きさ 12 で 16.2px）。選んだタブはその色の枠と、その色を薄く敷いた背景で囲み、選んでいないタブは字の色だけにする。0 件で選んでいないタブは字を控えめな色にする。`host.luau` が badge の tone でタブの色を、role（`local-projects.tab-on`・`local-projects.tab`・`local-projects.tab-empty`）で選んだタブと 0 件のタブを `list.css` に渡す
- 字の大きさ: Herdr アプリの一覧の mod の大きさと強弱に合わせ、Herdr の px を 1.25 倍した値（UI の字の大きさ 13 での値）を当てる。本文と行の題名は Tern の UI の字の大きさの 1.25 倍（UI の字の大きさ 12 で 15px）、行の高さは本文の 1.5 倍ほど（同じく 22.2px）で、Tern の UI の字の大きさの設定（`⌘=` など）に合わせて変わる。UI の字の大きさ 12 では、行の 2 行目が 13.85px、「質問」・行の右端・見出しが 12.7px、umbrella・一番上の行が 13.3px、詳細の画面の質問の本文が 16.15px（行の高さは字の 1.55 倍）、その見出しが `#` 28.3px・`##` 21px・`###` 18.2px（本文と同じ色の太字。`#` と `##` は下に線を引く）、選択肢のボタンの高さが 25.4px（字は 13.85px）、「← 一覧」の字が 12.7px。字の色は Herdr の名前を意味の同じ Tern の色にする（id・見出し・右端は控えめな色、報告の要約・umbrella はそれより明るい控えめな色、「質問」は赤の太字、「質問を準備中」は報告の要約と同じ控えめな色の太字）。`host.luau` が node の role（`local-projects.row-title`・`row-meta`・`row-note`・`group`・`umbrella`・`head`・`back`・`choice` など）で大きさを、span の tone で色を `list.css` に渡す。プラグインの `tern-plugin/list.css`（`plugin.toml` の `styles`）で当てていて、Tern 自体の設定は変えない。manifest の styles は window 全体に効くので、どの規則もこのブロックの region（`.sf-region[data-surface='plugin.local-projects.list']`）で範囲を絞る
- `pj ls` が終わったら: stderr の最後の行を出して 2 秒後につなぎ直す（TUI と同じ）。ブロックを閉じると、そのブロックが起こした `pj ls` を止める。選んでいる行と回答欄の書きかけは、再読み込みと daemon の再起動の後には戻さない
- 入れ直し: link したフォルダの変更は daemon が読み直すが、main を pull した後に行を押しても thread の画面が開かないときは、`tern plugin unlink local-projects` の後に `tern plugin link <この repo の main の checkout>/tern-plugin` で入れ直す。入れ直したら `tern plugin list` にエラーなく `local-projects` が出ることを確かめる
- 外し方: `tern plugin unlink local-projects`
- テスト: 起こすプログラムと manifest の形、`list.css` の規則がこのブロックに範囲を絞っていること、`host.luau` のタブの tone が中核のタブの色の写しになっていること、見出しの tone（`GROUP_TONE`）が Herdr アプリの一覧の mod の見出しの色（`herdr-mod/src/main.js` の `COLOR`）の写しになっていることは `bun test core/tests/tern-plugin.test.ts`（CI でも流れる）。画面と操作は Tern の中でしか確かめられないので、repo の中を作業フォルダにして `tern plugin test tern-plugin tern-plugin/tests/<シナリオ>.txt --out <フォルダ>` を手元で流す（daemon に入れず、headless の Tern で開いて PNG を撮る。使い捨ての project は `tern-plugin/tests/make-fixture.sh` が作る）。`list.txt` は一覧を開く（質問を準備中の行の印も見る。`make-fixture.sh` はその行に、user の hc の動いている terminal を 1 つ読んで使う。無ければ理由を出して止まる。一番上の行の「質問 1」、見出し・行の role、行の右端の `opus · 1.2k` も確かめる。経過時間は日が進むと変わるので見ない）・タブを切り替える（タブの tone と role も確かめる）・一番上の行の「質問 N」で要対応のタブの一覧の画面に戻る（一覧と詳細の両方から）・行を押す（質問の無い詳細の行は報告の要約を出して回答欄を出さない、質問のある行は詳細の画面の回答欄へ。thread の画面を開く経路は、開いたタブの `pj attach` が user の動いている hc の terminal に繋がりうるので流さない）・`Enter` で詳細の画面へ・`Esc` と「← 一覧」で一覧の画面へ・選択肢で回答欄に入れる・開き直すと書きかけが戻る、`outside.txt` は project の外から開く、`send.txt` は送れなかった理由を出して詳細の画面に残る。headless の Tern は負荷が高いと打ったキーやクリックを取りこぼし、ライトとダークの片方で落ちることがある。落ちたら流し直す

## 確かめ方

1. Tern の版を `tern --version` で見る
2. Tern のシェルで `pj open <名前>` の後、coordinator が起動し、右の pane に一覧（要対応、作業中、待ち、対応完了のタブ）が出て、フォーカスが coordinator にある。project の `project.json` の `host` が `tern`
3. coordinator に作業を頼んで thread が起動すると、一覧に行が足される。行で `Enter` を押すと、thread の画面が coordinator のセッションのタブに出る
4. `pj ls <project のフォルダ> --json` が、質問のある thread に `choices` を出す
5. 一覧のプラグインを入れたなら、`tern plugin list` に `local-projects` がエラーなく出る
