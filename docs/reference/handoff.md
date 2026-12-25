# coordinator の会話の引き継ぎと memory の整理

[仕組みの細部の目次](README.md)

## 引き継ぎ（`/pj:clear`・`/pj:exit`）

coordinator の会話が長くなったら、coordinator に「引き継いで」と言うか `/pj:clear` を打つ（どちらも同じ手順）。
coordinator の prompt の改訂を効かせたいときは、「終わらせて」と言うか `/pj:exit` を打つ。
coordinator は同じく progress を書いて `bin/handoff --exit` を呼び、開き直しのコマンド（`pj open <name> --new`）を user に伝える。
補助はターンの終わりと片付けを待ち、片付けの結果を progress の末尾（「## 終了の前に handoff が足したこと」）に足してから `/exit` を打って自分も終わる。
見張りは coordinator の claude の PID が消えた次の周期（60 秒以内）に終わる。
開き直した会話は「会話を始めるとき」の手順で progress を読んで続ける（`/clear` では system prompt が新しくならないため）。
以下は `clear` の流れ。
coordinator が進行状況を `memory/progress.md` に書いて `bin/handoff` を呼ぶと、補助がそのターンの終わりを待って coordinator の terminal に `/clear` を打ち、続けて progress と thread の `status.json` を読むよう入力を送る。
progress の保存より後に届いた報告は、`status.json` の時刻で拾う。
補助はターンの終わりを待つ間に、終わった thread を `bin/cleanup <project のフォルダ> --handoff` で片付け、片付けた thread の id と残した thread の理由の種類を最初の入力に添える（判定は一覧と同じで、一覧を出さずに消す。引き継ぎを頼んだことを承認とみなし、user には聞かない。消せても、progress の「動いている thread」に id がある thread と、progress の後に `status.json` を書いた thread は残す。片付けに失敗しても `/clear` は止めず、失敗を最初の入力で知らせる）。
会話の途中では、coordinator は user に頼まれたときと `--merged` のほかは片付けない。

`/clear` では prompt と許可の更新は効かないので、効かせるには開き直す。

## project memory の整理

`bin/handoff` は、project memory の索引（`memory/MEMORY.md`）の行が前の整理（project の `memory-tidied` に行数を残す）から 10 行以上増えたか、要約（リンクの後ろの `— ` より後。jq の length で文字単位に数える）が 120 文字を超える行があれば、整理の候補を洗い出す thread（sonnet）も起動する（引き継ぎを頼んだことを承認とみなし、user には聞かない。候補が答えを待っている間と、前の整理の thread が終わっていない間は起動しない）。
thread は終わった件にしか効かない memory と、直した要約を project の `memory-cleanup.md` に通しの番号つきで書き、`bin/memory <project のフォルダ> check` で検査する。
coordinator は中身を読まずに件数だけを user に示し、承認された番号を `bin/memory <project のフォルダ> apply <番号...>`（`all`・`all --except <番号...>`・`<番号>-<番号>`・`none`）で行う。
外す memory は `memory/archive/` へ移して索引から行を外し、要約は索引の行を書き換え、候補のファイルを消す。
全件を先に検査し、1 件でも通らなければ何も変えない（名前を渡す `archive <名前>...`・`summary <名前> <新しい要約>...` もある）。
thread は起動時に索引を読まず、brief の「関係する memory」に挙がったファイルを読む（brief にその欄が無ければ、これまでどおり索引を読む）。
