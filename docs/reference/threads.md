# thread の起動・追加の依頼・報告

[仕組みの細部の目次](README.md)

## thread の起動（`bin/start`）

coordinator は `bin/start` を呼ぶ。
thread の起動。
会話の記録で最初のメッセージの後に API への送信が書かれたことを確かめる。
API に送る前に取り消されて brief が入力欄に戻ったら、入力欄が brief であることを確かめて Enter で 2 回まで送り直し、それでも始まらなければ terminal を終わらせて失敗する。
`bin/message` の再開も同じ。
terminal には会話の id のラベル `thread.session` を付け、`hc run` が失敗を返しても作られていた terminal はそれで探して止める。
起動できなかった thread のフォルダは `threads/.deleted/` へ移し、id を使い直さない。

## 追加の依頼（`bin/message`）

coordinator は `bin/message` を呼ぶ。
追加の依頼。
止まった thread は同じ会話を再開してから送る。
記録の terminal の状態を hc から読めないときと、同じ会話の claude がほかの terminal で動いているときは再開しない。
prompt cache が切れた大きな thread は再開せず、新しい thread で続ける。
（[cache.md](cache.md) の「local projects のキャッシュ切れの引き継ぎ」）

## 報告（`bin/report`）

thread は `bin/report` を呼ぶ。
`done` / `blocked` / `needs-you` / `waiting` の報告。
coordinator の入力に届く。
`waiting` には `--within <分>` で完了見込みを付ける。
`--detail-file` のファイルは報告ごとに thread のフォルダの `reports/<時刻>-<status>.md` へ写し、coordinator にはその写しのパスを送るので、前の報告の詳細は消えない。
報告の 1 行と `status.json` の `contextTokens` には、会話の記録の最後の assistant の `usage` から取った thread の context の大きさ（トークン数。claude の statusline と同じ値）を付け、取れなければ付けずに報告する。
coordinator が許可の確認や認証のダイアログで止まっていて `hc send` が断ったときは、記録（`status.json`・ラベル・詳細の写し）はしたまま終了コード 3 で終わり、記録は済んでいて打ち直さなくてよいことを出力で伝え、送れなかった報告を thread のフォルダの `report-pending` に残す。
見張りが 1 分ごとに `bin/resend-reports` で、thread が送ったときと同じ `<hc from="<thread の terminal>">` の形に「後から送り直した」ことを添えて送り直す。
その後に次の報告をしたか引き継いだ報告は送らずに消す。
同じ報告を打ち直したときは、記録はし直さず送信だけをやり直す。

## local projects の完了の報告

thread の `done` の詳細（`--detail-file`）には、見出し「確認した根拠」（完了条件ごとに、確認した方法。実行したコマンドと結果）と「前提との食い違い」（brief の前提と食い違った事実。無ければ「なし」）の 2 欄が要る。coordinator は done を user に伝える前に、この 2 欄だけを読む。thread の言い切りをそのまま user に流さず、brief の前提の誤りを後の thread に持ち越さないため。

- `bin/report` は、`done` に `--detail-file` が無いか、2 つの見出しのどちらかが無い・見出しの下が空のとき、何も記録せず送らずに失敗し、書き足す見出しの雛形を出力する。見出しの段と後ろの補足（「確認した根拠（完了条件ごと）」など）は問わない。中身が欄を埋めただけかは見ない
- 1 つ目の欄は、名前を「確認した根拠」に改める前の「確かめた根拠」も受け付ける。改める前の指示で起動した thread は、再開しても system prompt が起動時のままで古い名前を書くため。失敗の出力の雛形は新しい名前だけを出す
- 欄を求める指示は prompt にあるので、新しく起動した thread と `bin/open <name> --new` で開いた coordinator にだけ効く。前に起動した thread も `report` の失敗の出力で欄を知って書き足せる。開き直していない coordinator は 2 欄を読まないが、詳細の写しはこれまでどおり届く

## local projects の done の後の入力と報告の印

thread の最後の報告が、続きの依頼を受けないまま残っていることは、thread のフォルダの `report-current`（`<status> <報告の時刻>` の 1 行。報告の印）で表す。一覧・`cleanup`・`start` の「並行して動く thread」はこのファイルを読む。hc の terminal のラベル（`report`・`report.at`）は、thread のフォルダを見ない sidebar（`my-agents` の `kids.js`）のための写し。一覧の mod と `my-agents` の件数は、ラベルの時刻の変化を `threads/` を読み直すきっかけにも使う（`threads/` の監視が止まっても報告が遅れないように）が、判定には使わない。`bin/` は印のファイルを変えてからラベルを変える。

thread が入力を受けると、UserPromptSubmit の hook（`agent/src/claude/hooks/prompt-submitted`）が前の報告の印を消す。done の後の「coordinator に伝えた？」のような入力に、thread がツールを使わず返事だけで答えたら、Stop の hook（`agent/src/claude/hooks/turn-stopped`）が done の印を付け直す。ツールを使ったターンと、done 以外の報告の後では付け直さない。

- Stop の hook は入力を受け取ったらすぐ終え、判定は後ろのプロセスで行う。claude は hook が終わるまでターンを終えず、アカウントによっては最後の返事を hook が終わった後に会話の記録に書くため。付け直すまでの間（1 秒以内）、一覧では未報告に見える
- 判定の間に次の入力が来ていたら付け直さない。入力の hook が thread のフォルダの `input-id` に書く入力の id と、会話の記録にある最後の人の入力の id を比べて見分ける
- 後ろのプロセスの失敗は、thread のフォルダの `turn-stopped.log` に 1 件 1 行（時刻・終了コード・理由のタブ区切り）で残る。直近の 50 件だけを持つ。失敗しなければファイルはできない。全 thread の分は `tail -n 5 .local/local-projects/<name>/threads/*/turn-stopped.log` で読める

作業中に送った続きの依頼は、入力の hook が送った時点で動いて印を消し、会話の記録には同じターンの途中（実行中のツールの結果の後ろ）に `queued_command` として渡る。渡る前に thread が前の依頼を報告すると、印が続きの入力より後に付く。

- 入力の hook は、入力を受けた時点の会話の記録の大きさ（バイト数）を thread のフォルダの `input-transcript-size` に書く。`report` は、記録のその位置より後ろに人の入力（Stop の hook と同じ user の行と、`queued_command`）が無ければ、印とラベルを置かない。`status.json`・詳細の写し・coordinator への送信はこれまでどおり行う
- `input-transcript-size` が無い（この版より前の hook が動いた）・会話の記録が読めないときは、これまでどおり印を置く
- 印を置かなかった報告は、thread のフォルダの `report-unmarked.log` に 1 件 1 行（時刻・終了コード（いつも 1）・理由のタブ区切り。理由は報告の status、印を置く前と置いた後のどちらで見たか、`input-transcript-size` の値、その時点の会話の記録の大きさ）で残る。直近の 50 件だけを持つ。thread には出さない（出すと thread が報告を打ち直す）。続きの依頼を送っていない thread に行が増えていたら、入力の hook が記録の書き込みより前に動くという前提が Claude Code の版で崩れている。全 thread の分は `tail -n 5 .local/local-projects/<name>/threads/*/report-unmarked.log` で読める
- 作業中に送った質問に thread が同じターンの中で返事だけで答えると、印が付かず、Stop の hook も付け直さない（`queued_command` を人の入力に数えないため）。一覧では未報告に出て、`cleanup` は残す
- 順番待ちに入れた入力を取り下げると（入力の hook は動いたが、入力が会話の記録に渡らない）、次の人の入力が記録に書かれるまで報告の印が付かず、一覧では未報告に出て、`cleanup` は残す
- 続きの入力が 2 件、ごく短い間に重なると見分けられない。2 件目の入力の hook が記録の大きさを測ってから 2 件目が順番待ちに入るまで（Claude Code 2.1.355 で約 40 ミリ秒）の間に、1 件目だけが thread に渡り、その時点で前の依頼を報告すると、2 件目が残っていても印が付く。その後に 2 件目を報告せずに終えるか terminal が消えると、`cleanup` の「消せる」に入りうる。2 件をまとめて順番待ちに入れた場合（間が 0.2 秒でも）は一緒に渡るので起きない
- `cleanup` は、terminal が無い・止まっている thread でも、`input-id` があれば印で続きの依頼を見分けて残す。`input-id` の無い thread（入力で印を消す版より前に報告した）は、terminal が動いているときだけ見る

## local projects の並行して動く thread

並行する thread が同じファイル（README の同じ行、テストの同じ場所など）を触ると取り込みで衝突し、テストの全件を同時に流すとマシン全体が重くなる。`bin/start` は、起動の時点で同じ project で動いている thread を brief の末尾に 1 節で添え、起動した thread が前もって判断できるようにする。

- 載せるのは、引き継いでおらず（`thread.json` の `supersededBy` なし）、terminal の前面で thread の claude が動いていて（`message` が送る前に使う判定と同じ）、done を報告した後に止まっていない（報告の印が `done` でない。一覧の「報告済み」と同じ）thread。needs-you・waiting で止まっている thread は、続きで同じ worktree を触るので載せる。hc から状態を読めなかった thread は、分からないと添えて載せる
- 1 行に id・題名・`worktrees.txt` に記録した worktree を並べ、続けて「同じファイルを触るなら report.md に書き、後から取り込まれる側として main へ載せ直す前提で進める。テストの全件など重い処理は重ねて流さない」と書く。動いている thread が無ければ何も足さない
- `brief.md` にも書く（最初のメッセージが取り消されたとき、thread は `brief.md` を読む）。`message` の引き継ぎは `--handoff-from <前の id>` を渡し、起動の後に止める前の thread を載せない
- 起動の時点の写しなので、後から起動した thread は載らない。別の project の thread も載せない
