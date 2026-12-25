# 入口 `pj`

[仕組みの細部の目次](README.md)

## local projects の入口 `pj`

`bin/pj` は `bin/` のスクリプトを呼び分ける入口。`pj open`・`pj start`・`pj message`・`pj report`・`pj answer` は、後ろの引数をそのまま `bin/<サブコマンド>` に渡す（`pj answer` は一覧の回答欄の答えを送る `bin/answer`。TUI が使う）。`pj answer <project のフォルダ> <id> <送る 1 行>` は一覧が組んだ 1 行（`<id> は <答え>（一覧の回答欄から）`）を受け、`pj answer <project のフォルダ> <id> --value <回答欄の文>` は回答欄の文をそのまま受けて、一覧と同じ `answer.js` の `answerLine` で 1 行に組んで送る（`answer.js` を使えない Tern のプラグインのための形。行は ` / ` でつなぎ、中身が空なら送らない）。`bin/` のスクリプトはいまのパスのまま使える（`project.json` の `coordinator.bin` と、動いている coordinator・thread の prompt が絶対パスで呼ぶ）。`pj` は symlink から呼んでも、symlink の先の `bin/` を使う。

- `pj ls <project のフォルダ> [--json]`: thread の一覧を出す。`--json` は、一覧のタブ（要対応・作業中・待ち・対応完了）の判定まで済ませた JSON（`version`・`project`・`umbrella`・`watch`・`tabs`・`threads`）。`watch` は、一覧が変わりうるときに中身が変わるフォルダの絶対パス（いまは `<project のフォルダ>/threads`）。my-agents はここを監視して読み直す。画面（TUI・Tern のプラグイン `tern-plugin/`）と my-agents が、thread のファイルの置き場所や判定の写しを持たずに同じ一覧を読むための形。thread ごとに見出し（`group`）・タブ（`tab`）・要約（`summary`）のほか、画面が thread のファイルを読まずに描けるよう、モデル（`model`）・質問の題名（`question`）と全文（`questionText`）・質問の選択肢（`choices`。`### A: <案の名前>` の見出しを `answer.js` の `choicesOf` で読んだ `[{ "key": "A", "name": "<案の名前>" }]`。見出しが無ければ `[]`、質問が無ければ null）・質問を準備中か（`questionPending`。thread が needs-you・blocked を報告し、coordinator が質問のファイルをまだ書いていない行で真。判定は `state.js` の `isQuestionPending`）・最後の報告（`report`。`contextTokens` を含む）を出す。`report` の項目は `status.json` に欠けていても消さずに null にする。`--json` が無ければ、タブ・見出し・id・題名・要約をタブ区切りで出す
  - 本体は `bin/pj-ls.ts`（bun）。判定は `state.js`（`rowsOf`・`tabOf`・`tabCountsOf` など）をそのまま使い、thread のファイルは `bin/thread-files.ts` が一覧の mod（`main.js` の thread の読み込み）と同じ規則（`state.js` の `threadIdsOf`・`threadOf`）で読む。terminal の様子は `core/src/lib/host.ts` の `hostTerminals` から取る（thread の動いている terminal の分だけ host に問う）
  - `version` は、項目を消す・意味を変えるときだけ上げる。項目を足すだけなら上げない
  - host から terminal の様子を読めない・10 秒待っても応答が無いときは、全部を止まった thread として出さずに失敗する。`threads/` が無い・壊れた `thread.json`・`status.json`・`project.json` があるときも、誤った一覧を出さずに、読めなかったファイルを 1 行出して失敗する
- `pj ls <project のフォルダ> --json --watch`: 一覧の JSON（`--json` と同じもの）を改行の無い 1 行に詰めて、起動してすぐ 1 行出し、その後は中身が変わったときだけ 1 行出し続ける（TUI が使う）。`--watch` は `--json` と一緒のときだけ受ける
  - 変化の受け方: terminal の変化は `core/src/lib/host.ts` の `hostEvents`（host の terminal 全部の様子を変わるたびに渡す。hc では `hc events --json` を `hostTerminals` と同じ形に読み替える）で、`threads/` と `project.json` の変化は project のフォルダの `fs.watch`（macOS では FSEvents）で受ける。取りこぼしに備えて 30 秒ごとに stat で見比べ（変わったファイルだけ開く）、動いている thread の terminal のうち `thread.json` をまだ読めていないものは 1 秒おきに読み直す。何も起きていない間は host に問い合わせず、ファイルも読み直さない。周期的に `pj ls --json` を呼ぶ形は、thread 32 の project で 1 回 CPU 0.19〜0.32 秒かかり、何も起きていない間も CPU を使い続けるので取らない
  - 読めないファイルがある間は、理由を stderr に 1 行出してその回の一覧を出さずに監視を続け、直ったら次の変化で出す。host から変化を受けられなくなったら、理由を stderr に 1 行出して 1 で終わる（つなぎ直すのは呼び出し側）
- `pj status <project のフォルダ> [--peek]`: coordinator の `/pj:status` と同じ出力（前回見せた後に終わった thread・あなた待ち・取り込み待ちの PR・動いている thread・前回からの見張りの知らせ）をシェルで見る。本体は `bin/status.ts` で、一覧の読み取りは `pj ls` と同じ `bin/thread-listing.ts` を使う。見せた時刻を `<project>/status-shown-at` に書き、次の「前回から」の区切りにする。`--peek` なら書かない
- `pj attach <project のフォルダ> <thread の id>`: thread の terminal の画面を開く。本体は `bin/attach.ts`（bun）で、`core/src/lib/host.ts` の `hostAttach`（hc なら `hc attach`）を使う。thread が無い・`thread.json` に terminal が無い・terminal が動いていないときは、理由を出して失敗する
