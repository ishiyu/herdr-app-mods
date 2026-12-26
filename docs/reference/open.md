# project を開く（`pj open`）と見張り

[仕組みの細部の目次](README.md)

## `pj open`

使うときは herdr-app の terminal で、repo の中から `pj open <name>` を呼ぶ（入口の alias は[Herdr で local projects を使う](../setup-herdr.md) の「2. 入口の `pj` を PATH から呼べるようにする」。`--new` で前回の会話を引き継がない）。
同じ project の coordinator の claude が別の terminal（`project.json` に記録された coordinator の terminal）で動いているとき（`--new` でも）と、その terminal の状態を hc から読めないときは、何も書き換えずに断り、その terminal の番号を出す（そちらへ移るか、そちらで `/pj:exit` で終えてから開き直す）。
2 つ目の coordinator を開くと、報告や知らせが新しい方にしか届かなくなるため。
project のフォルダを作り、右に一覧の pane を開き、その terminal で coordinator を起動する。

## 見張り（`bin/watch`）

`open` は coordinator の terminal の子として見張り（`bin/watch`）を起動し、`waiting` の完了見込みを過ぎても次の報告が無い thread と、一度も報告が無いまま会話の記録に 10 分行が足されていない thread（記録の最後の行の時刻で数える。Claude Code は行を足さずに記録の更新時刻だけを進めることがあるため、更新時刻では決めない。最後の行から 10 分たつまでは記録を読まず、その時刻を `threads/<id>/stall-due` に書いておく。許可待ちを除き、thread ごとに 1 回）を coordinator に知らせる（この 2 つの知らせは、見張りが `monitor/monitors.json` の登録から読み込んで周期ごとに回す監視の部品 overdue（`monitor/src/overdue/`）にある。`open` が渡した coordinator の claude の PID が消えたら終わる。terminal の子でも、`open` を打ったシェルが残る限り hc は止めないため。開き直すと新しい見張りが前の見張りを止めるので、project ごとに 1 本で、動いている見張りの PID は project の `watch.pid`）。

親に自分で知らせない host（Tern）では、見張りは thread の終了（`[thread <id> exited]`）と許可待ち（`[thread <id> blocked]`。1 回の許可待ちに 1 回）も coordinator に知らせる（監視の部品 parent-notes。`monitor/src/parent-notes/`）。片付け・引き継ぎ・Chrome の再開で local projects が止めた thread（thread のフォルダの `stopping` の印がその terminal）の終了は知らせない。hc では hc が知らせるので、見張りは知らせない。

クラウドのセッションの知らせの常駐（`monitor/src/claude-cloud/cloud-watch.mjs`）も `open` が起動する（`monitor/monitors.json` に登録した監視の部品 claude-cloud の常駐）。中身は [cloud-watch.md](cloud-watch.md) にある。
