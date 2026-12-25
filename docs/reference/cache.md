# prompt cache が切れたときの引き継ぎと延長

[仕組みの細部の目次](README.md)

## local projects のキャッシュ切れの引き継ぎ

claude の prompt cache は、最後の要求から 1 時間で切れる。切れた会話に送ると、次の要求で会話全体を cache に書き直し、入力単価の 2 倍がかかる（300k の会話なら入力 600k トークン分）。起動直後の thread は約 80k なので、大きな会話は再開せず、最後の報告を材料に新しい thread で続けるほうが安い。

- `bin/message` は、送る前に thread の会話の記録を見て、最後の API 呼び出しから 55 分以上たち、context が 150k 以上なら、送らずに引き継ぐ。terminal で claude が動いていても判定する（cache の寿命はプロセスの生死と関係ない）。ただし作業中・許可待ちの claude は止めず、これまでどおり送る
- 最後の API 呼び出しの時刻は、本体の会話の assistant の行（subagent・API のエラー・`<synthetic>` の行を除く）と、席を外した後の要約（`away_summary`。本体と同じ前置きを読むので寿命が延びる）の新しいほうの timestamp。assistant の行の時刻は要求の開始より遅く、差は直近の記録で最大 4 分半ほどなので、閾値を 60 分より 5 分短くしてある。会話の記録や応答の行が無ければ（起動直後など）引き継がない
- 引き継ぎ: 前の thread の最後の報告（`status.json` の要約と詳細の写し）・未回答の質問（`question.md`。user の答え「A で」だけでも通じるように）・移す worktree・今回の本文を brief にして、`bin/start` で「<題名>（続き）」を同じ model で起動する。起動に成功してから、前の thread の `thread.json` に `supersededBy`（引き継ぎ先の id）を書き、`status.json` を `superseded`（前の報告の要約を summary に入れ、詳細の写しは指したまま）にし、前の報告の印（`report-current`）と terminal のラベル `report` を消し（terminal が無ければラベルは消しに行かない）、`worktrees.txt` を引き継ぎ先へ移し、質問を回答済みにして、claude が動いていれば止める。起動に失敗したら前の thread には何もせず失敗する
- 出力は `引き継いで起動 → <新 id> (<terminal>)（<旧 id> はキャッシュ切れのため再開せず。最後の API 呼び出しから N 分、context Nk）` と `THREAD_ID=<新 id>`。引き継いだ thread に `message` で送ると、引き継ぎ先を示して断る
- `status.json` が `superseded` なので、見張りは前の thread の waiting の遅れも stalled も知らせず、coordinator が会話を始めるときに質問を書き直すこともない。一覧では止まった thread（対応完了。未回答の質問が残っていればあなた待ち）に出て、要約は最後の報告（superseded の要約）になる。claude を止められず terminal が残っていても、一覧は引き継いだ thread に terminal を結ばないので同じに出る。sidebar（my-agents）も、ラベル `report` を消すので Needs you に出さない
- `cleanup` は、引き継ぎ先が残っている間は前の thread を「残す」に理由つきで出し（引き継ぎ先の brief が前の thread のフォルダを指す）、引き継ぎ先を消すときに一緒に消す（`--merged` も同じ）。worktree は引き継ぎ先だけが記録するので、前の thread の片付けが引き継ぎ先の worktree を消すことはない
- user が前の thread の画面で直接話しかけたときは `message` を通らないので、この判定はかからない。thread の prompt は、引き継げるように report.md へ worktree・変更したファイル・未完了の作業と次の手を書くよう求める（新しく起動した thread から効く）

## local projects の coordinator の引き継ぎの提案

coordinator（opus）の prompt cache が切れると、次の入力で会話の全体を書き直す。書き込みの単価は読み込みの 40 倍で、300k の会話なら 1 回 API 換算で約 $2.2 かかる。引き継ぐ（progress を書いて `/clear`）と会話は約 110k から始まるが、progress を書くターンも cache が切れた後だと書き直しを払う。そこで、cache が温かいうちに user へ引き継ぎを提案させる。提案するかは script が決め、実行は user の承認の後（coordinator の prompt の「会話の引き継ぎ」）。

- `bin/open` は coordinator に SessionStart hook を渡し、起動・再開・`/clear` のたびに会話の id を project の `coordinator-session` に書かせる（`/clear` で会話の id が変わる）。見張りと `report` は、この id で coordinator の会話の記録から context（最後の assistant の `usage`）と最後の応答の時刻（`agent/src/claude/transcript.ts` の `lastApiCallEpoch`）を取る
- 見張り（`bin/watch`）: cache を延ばす時間帯（下の「local projects の coordinator・thread の prompt cache の延長」）の外で、coordinator の最後の応答から 50 分たち、55 分を過ぎる前で、context が 200k 以上、coordinator の hc の状態が idle か done なら、`[local-projects cache]` で始まる知らせを送る。時間帯の中では、見張りが cache を延ばすので送らない（「あと数分で切れる」が成り立たない）。知らせは user に返す 1 行を含み、ほかの作業をしないよう求める。知らせのターンで cache は 1 時間延びるので、user が戻ってから承認しても温かいうちに引き継げる。55 分を過ぎたら送らない（知らせのターンが書き直しを払う）。coordinator の会話の記録を読むのは、最後に読んだ応答から 50 分たつ時刻だけで、ほかの周期はプロセスを起動しない（その間に新しい応答があっても、その 50 分後はもっと後なので見逃さない）。記録の更新時刻では決めない。Claude Code は止まっている会話の記録も先頭の metadata の行を書き直し、行が増えないまま更新時刻が進む（最後の応答の約 41 分後に進んだ例がある）ので、更新時刻で 50 分を数えると機会を見送る
- `bin/report`: `waiting` でない報告を送るとき、coordinator の context が 200k 以上なら、報告の行の末尾に `[local-projects cache]` の添え書き（報告を扱った後に添える 1 行）を付ける。user がその場にいる作業の区切りで提案させるため。coordinator の会話の大きさが取れなくても報告は送る
- 同じ会話で提案を重ねない: 提案した会話の id と context を project の `handoff-proposed` に書き、見張りと `report` で共有する。同じ会話では、前の提案から context が 50k 以上増えるまで提案しない。`/clear` で会話が変われば数え直す
- 閾値は `lib/keepalive.ts` の `IDLE_MIN`・`LATEST_MIN`、`bin/watch.ts` の `CACHE_NOTICE_MIN_TOKENS`、`bin/report` の `HANDOFF_PROPOSE_MIN_TOKENS`、`lib/handoff-proposal.ts` の `HANDOFF_PROPOSE_STEP_TOKENS`
- 効くのは、SessionStart hook を渡した `open` で開き直した coordinator から（`--new` は要らない。知らせの本文が何をするかを伝えるので、前の prompt のままの会話でも動く）。開き直すと見張りも新しいコードに入れ替わる

## local projects の coordinator・thread の prompt cache の延長

決めた時間帯（既定は平日の 9:00〜21:00。祝日は考えない）は、coordinator の prompt cache が切れる前に、見張り（`bin/watch`）が coordinator に短い入力を送って cache を 1 時間延ばす。切れた後の最初の入力は会話の全体を書き直す（opus 5.5 は書き込みが読み込みの 40 倍で、150k の会話なら API 換算で約 $1.0）が、延ばす入力は読み込みが大半で約 $0.04 で済む。報告した thread も同じ時間帯に延ばす（下の「thread の延長」）。

- 送る時刻: coordinator の最後の応答（`agent/src/claude/transcript.ts` の `lastApiCallEpoch`）から 50 分たち、55 分を過ぎる前。時間帯は送る時刻で見るので、9:00 より前に使われた会話も 9:00 を過ぎてから延ばし、21:00 を過ぎたら送らない
- 本文は `[local-projects keepalive]` で始まり、ツールを呼ばず「.」だけを返すよう求める（対応を本文に書くので、prompt には行を足していない）。coordinator 自身の要求なので前置きは必ず同じで、statusline の cache の残りと my-agents の丸も延びた時刻を出す。画面と会話には 1 往復が残り、ターンが終わるので、見ていない coordinator では herdr-app の通知（toast と完了の音）が出うる（thread の報告のターンと同じ出方）
- 入力欄が空でないとき: 中身は人の書きかけか、Claude Code が turn の後に出す次の入力の候補（灰色の文字）。`hc read` の画面は色を落とし、候補は会話の記録にも残らないので見分けられない。次の周期（60 秒後）も同じ中身なら Ctrl+S を押してから送る。書きかけなら退避され、送った後に Claude Code が入力欄へ戻す。候補なら Ctrl+S は何も起こさず、送った本文は候補とつながらずに届く。中身が変わり続ける（人が打っている）間は押さない
- 送らないとき: coordinator が作業中・許可待ちなど待ちでない（作業中は要求のたびに延びる）、退避がある（入力欄の上の罫線のすぐ上の行の右端に、Claude Code 2.1.325 までは `› stashed`、2.1.326 からは `draft stashed`。Ctrl+S は前の退避を上書きするか取り出してしまう）、入力欄が人の打っている途中で変わり続ける、最後の要求の cache の寿命が 1h でない（利用枠を超えて usage credits を使う間は 5m で、もう切れている）、最後の応答が API のエラー（利用枠の上限など）、55 分を過ぎてから初めて見た（PC の sleep など。切れているかもしれない）。待ちでない・退避・入力欄が空でないときは周期ごとに見直す
- 時間帯の中では、見張りの `[local-projects cache]` は送らない。時間帯の外と、止めたときは今までどおり送る。`bin/report` の作業の区切りの提案は時間帯によらない
- 止め方・時間帯の変え方: `~/.config/local-projects/coordinator-keepalive.txt` に 1 行で書く。`1-5 09:00-21:00`（曜日 1=月〜7=日 の範囲と時刻の範囲。終わりの時刻は含まない）の形か、`off` で止める。`#` から後ろは読まない。ファイルが無ければ `1-5 09:00-21:00`。書式が違えば延ばさずに記録に `setting` と残す。設定は機会ごとに読み直すので、開き直さずに効く
- 記録: project の `keepalive.log` に、cache が切れそうになった機会（会話と最後の応答の組）ごとに 1 行。タブ区切りで、時刻・project・`sent` か `skipped`・理由・最後の応答からの分・context・会話の id・相手（`coordinator` か thread の id）。`sent` の理由は、入力欄が空なら `-`、書きかけを退避して送ったら `stash`、候補だったら `suggestion`。`skipped` の理由は `outside-hours`・`late`・`draft`（入力欄が変わり続けたまま 55 分を過ぎた）・`stashed`・`working`・`blocked`・`ttl-5m`・`api-error`・`setting` など。55 分までに延ばせなかった機会は、最後に延ばせなかった理由で残す。数えるときは `awk -F'\t' '$3 == "skipped" { print $4 }' keepalive.log | sort | uniq -c`。扱っている機会は `keepalive-state` に置き、見張りが入れ替わっても同じ機会を 2 度記録しない
- 効くのは、`open` で開き直して見張りが新しいコードになった coordinator から（`--new` は要らない）

### thread の延長

thread に続きを頼む・質問の答えを送るときに cache が切れていると、受けたターンが会話の全体を書き直すか、context が大きければ `bin/message` が新しい thread に引き継ぐ（作業の文脈を失う）。見張りが `bin/thread-keepalive` を呼び、報告した thread にも coordinator と同じ時間帯・同じ時刻（最後の応答から 50〜55 分）に延ばす入力を送る。

- 送る相手: needs-you・blocked・waiting を報告した thread は時間帯の終わりまで延ばし続ける。done を報告した thread は、報告から 60 分の間の機会（報告の直後の 1 回）だけ延ばす。報告していない thread と、引き継いだ thread（superseded）には送らない。決めた根拠は、直近 14 日の thread 479 本の記録をなぞって、送り方ごとに延ばす費用と、避けられた書き直し・引き継ぎを比べた結果（pj-mod の t155）
- 本文は `[local-projects keepalive]` で始まり、ツールを呼ばず、report も打たず「.」だけを返すよう求める（thread の prompt にも同じ行がある）。この入力では、UserPromptSubmit の hook（`agent/src/claude/hooks/prompt-submitted`）が報告の印を消さず、Stop の hook（`agent/src/claude/hooks/turn-stopped`）が done の付け直しの判定で人の入力に数えないので、一覧の見出しと cleanup の判定は変わらない。延ばしたターンの間（数秒）だけ、thread は作業中と出る
- 送らないとき: coordinator と同じもの（時間帯の外・55 分を過ぎた・cache の寿命が 1h でない・API のエラー・作業中や許可待ち・退避がある）に加え、thread の claude が動いていないとき、入力欄が空でないとき。thread の claude は次の入力の候補を切って起動するので、入力欄に中身があれば人の書きかけとみて、Ctrl+S で退避してまでは送らない。作業中・書きかけ・退避のときは周期ごとに見直す
- 止め方: coordinator と同じ設定（`coordinator-keepalive.txt`）。thread だけを止める設定は無い
- 記録: coordinator と同じ `keepalive.log` に、相手の列を thread の id にして残す。done の報告から 60 分を過ぎた機会は `skipped done`、claude が動いていない機会は `skipped not-running`。thread ごとの扱っている機会は `threads/<id>/keepalive-state`、次に見る時刻（epoch 秒）は `threads/<id>/keepalive-due` に置く。見張りは次に見る時刻を過ぎた thread があるときだけ補助を起動する
- 効くのは、`open` で開き直して見張りが新しいコードになった coordinator の project から。hook と補助のスクリプトは、動いている thread にも次の入力から効く
