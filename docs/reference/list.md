# thread の一覧

[仕組みの細部の目次](README.md)

## Herdr の一覧の mod

mod は thread の一覧を pane に出す。
thread の記録（`threads/<id>/thread.json`・`status.json`）と terminal の状態を合わせ、要対応（許可待ち・エラー・あなた待ち・行き詰まり）/ 作業中 / 待ち（待機中・未報告）/ 対応完了（報告済み・停止）のタブに分け、タブには thread の数を添える（開いたときは要対応を選ぶ）。
タブの文字は theme の色で塗り分ける（要対応 `blocked`、作業中と待ち `working`、対応完了 `ansi2`）。
選んだタブの thread を見出しごとに、id・題名・モデル・最後の報告の時点の context の大きさ（例 `150k`）・最新の報告の要約を並べる。
thread が needs-you・blocked を報告してから coordinator が質問のファイル（`question.md`）を書くまでの行（判定は `state.js` の `isQuestionPending`）には、「質問」の印と同じ位置（id の後、題名の前）に「質問を準備中」を目立たない色（`t.muted`）で出す。まだ答えるものが無いので、2 行目（報告の要約）・押して開くもの・上の「質問 N」の件数は質問の無い行のまま変えない（件数は答えられる質問の数）。
行を押すと、あなた待ち・行き詰まりと止まった thread は pane の中で質問か最後の報告を開き（[questions.md](questions.md) の「local projects の質問」）、ほかの thread は画面を重ねて開く（`terminal.peek`）。
行の上のボタンで、押して開かない側（画面か詳細）を開く・タブに出す・停止する。
一覧は thread の起動と報告のたびに描き直す。

## local projects の一覧を terminal で開く（tui）

[tui](../../tui/) は、local projects の一覧（mod）と同じ情報を、terminal の中で動く画面（node と [Ink](https://github.com/vadimdemedes/ink)）として出すもの。mod ではないので `~/.config/herdr-app/mods/` には置かず、この repo の中から直接動かす。一覧と thread の状態は中核の `pj ls --json --watch` から読み、thread の画面は `pj attach`（開く）・`pj hide`（隠す）、回答欄の答えは `pj answer` で扱う（`pj` は repo の `core/src/bin/pj` を、TUI のフォルダからの相対パスで呼ぶ）。hc・Herdr・Tern と thread のファイル・`project.json` には直接触らない。どの thread をどの見出し・タブに入れるかは `pj ls` が決めた値（`group`・`tab`・`summary`・`tabs`）をそのまま描き、自分では判定しない。回答の 1 行の形、送信済みの印を出す条件と、色・ラベル・経過時間などの表示は、mod と同じ `core/src/state.js`・`answer.js`・`question-view.js` を import して使う（写しは作らない）。

- 入れ方: `pnpm -C tui install`（依存は `package.json` で版を固定し、`pnpm-lock.yaml` を git に入れる）。node 22.18 以上（`.ts` をそのまま動かす）
- 起動: `node tui/src/main.ts <project のフォルダ>`（1 project に 1 つ）
- 出すもの: ヘッダ（project の名前・未回答の質問の数・thread の数・umbrella）、4 つのタブ（要対応・作業中・待ち・対応完了）と件数、見出しごとの行（id・質問／回答を送信済み／質問を準備中の印・題名・モデル・context の大きさ・経過時間と、質問の一言か報告の要約）。質問を準備中の印（`pj ls --json` の `questionPending`）は mod と同じ位置に灰色の太字で出し（選んだ行は太字）、上の未回答の質問の数には数えない。質問（`question.md`）のある行で Enter を押すと質問の Markdown を開く（見出しは太字と下の線、推奨の選択肢は色と「推奨」の印、表は日本語の幅で桁をそろえる）。それ以外の行で Enter を押すと、`pj attach` で thread の画面を開く（Ink の画面を止めて端末を渡し、戻ったら描き直す。Tern で開いた project では、thread のタブに表示が切り替わってすぐ戻る）。開けなければ（terminal が動いていないなど）、`pj attach` の理由を一覧の上に一言で出す
- 回答欄: 質問を読んでいる間に選択肢の記号（`A`〜`Z`、小文字も可）を押すと、回答欄の先頭に `A。` を入れて回答欄へ移る。選択肢でない文字（日本語の確定など）を打つと、回答欄へ移ってそのまま入る。Enter は改行、`Ctrl+S` で送る（kitty keyboard protocol で ⌘ が届く terminal では ⌘Enter も）。`Tab` で質問と回答欄を行き来し、`Esc` で一覧に戻る。送るのは `pj answer`（mod と同じ `bin/answer`）で、1 行の形も同じ `<id> は <答え>（一覧の回答欄から）`。送れなければ `pj answer` の理由を回答欄の下に出す（待ちの上限は 150 秒）。日本語の変換は terminal が受け持ち、TUI は回答欄のカーソルの位置に terminal のカーソルを置く（変換中の文字がそこに出る）
- 一覧のキー: `↑↓`（`j` `k`）で行、`←→`（`h` `l`・`Tab`）か `1`〜`4` でタブ、`x` で選んでいる行の thread の画面を `pj hide` で隠す（Tern ではタブから外す。隠せなければ `pj hide` の理由を一覧の上に一言で出す。hc の project では「この host（hc）では thread の画面を隠しません」）、`q` か `Ctrl+C` で終わる
- 読み方: `pj ls <project> --json --watch` を子のプロセスとして 1 本流し、届いた一覧の行を描く（変わったときだけ届くので、何も起きていない間は何もしない。監視の仕組みは [pj.md](pj.md) の「local projects の入口 `pj`」の節）。`pj ls` の stderr の最後の 1 行を画面の上にエラーとして出し、次の一覧の行を受けたら消す。`pj ls` が終わったら、理由を出して 2 秒後につなぎ直す。経過時間の表示は 30 秒ごとに描き直して進める
- mod にあって、まだ無いもの: タブで開く・停止、最後の報告のファイルを開く（質問が回答済みになった後は報告の要約だけを出す）、方針（自律的にやってよいこと・確認すること）の欄
- テスト: `pnpm -C tui test`（`node --test tui/tests/*.test.ts`）
- 型の検査: `pnpm -C tui typecheck`（`tsc --noEmit`。対象は `tui/tsconfig.json` の `include`）
