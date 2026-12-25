# クラウドのセッションの知らせの常駐

[仕組みの細部の目次](README.md)

`open` は同じく coordinator の terminal の子として、クラウドのセッション（claude.ai の自動実装など）の知らせの常駐（`monitor/src/claude-cloud/cloud-watch.mjs`）を起動する。
この常駐と、次の `pr-watch` の Workers への書き込みは、監視の部品 claude-cloud（`monitor/src/claude-cloud/`）が持ち、中核は `monitor/monitors.json` の登録から読み込む（起動するかは部品の `daemon` が、Workers に書くかは部品の `onOutsidePrsClosed` が決める）。
常駐は project の `cloud-sessions.jsonl`（自動実装を呼んだときに記録される）にある呼び出しの着手・終わり・止まった・期限を過ぎたを、同じフォルダの `cloud-notice` で `[local-projects cloud]` で始まる 1 行にして coordinator に送る（送れなければ `cloud-notice-pending` に残し、次の見回り・送信で送り直す。動いている常駐の PID は `cloud-watch.pid` で、見張りと同じく開き直すと前の常駐を止める）。
読む先は手元の設定 `~/.config/local-projects/cloud-watch.conf` の `SOURCE=` で選ぶ（plugin にも対象の repo にも書かない）。
既定の `github` は、自動実装が GitHub に残すラベル（`auto-impl:running`・`auto-impl:failed`）と head が `implflow/<issue>` の PR を `POLL_SEC`（既定 90）秒ごとに gh の REST で読む。
見るのは終わっていない呼び出しだけで、無い間は gh を呼ばない。
ある間は repo ごとに 1 回の見回りで 3 回（running の issue・failed の issue・新しい順の PR）呼ぶ（PR が 1 ページに収まらないときと、failed を初めて見た issue で呼ぶ前から付いていたかを events で確かめるときだけ足す）。
着手・draft PR で終わった・止まった（呼んだ後に failed が付いた）のほか、呼んでから `NO_START_MIN`（既定 15）分 running が付かない・`NO_END_MIN`（既定 180）分たっても running のまま・running が外れたのに PR も failed も見えないを知らせ、`GIVE_UP_MIN`（既定 1440）分で見るのをやめる。
判定の状態は project の `cloud-github-state.json`（初めての起動では、いまの状態を控えるだけで知らせない）。
`monitor/src/claude-cloud/cloud-watch.mjs --once <project のフォルダ>` で 1 回だけ見回れる。
`SOURCE=workers` は、状態を集める Cloudflare Workers（cloud-session-hub）の設定（`~/.config/cloud-session-hub/config` の `URL=` の行と、Keychain のサービス名 `cloud-session-hub` の手元用のトークン）を使い、組み込みの WebSocket で Workers につなぎっぱなしにして出来事を 3 秒まとめて知らせる。
処理した出来事の通し番号を `cloud-cursor` に書き、つなぎ直すたびにそこから後を読み直す（初めての起動では過去を流さない）。
60 秒ごとの ping に 10 秒答えが無ければつなぎ直す。
このとき `pr-watch` は thread の外の PR のマージ・close を Workers の issue の表にも書く（書けなければ `cloud-hub-pending` に残して次に書き直す）。
`workers` で URL が無いときと、`SOURCE=` の値が違うときは、常駐を起動しない。
