# 終わった thread の片付けと PR の見張り

[仕組みの細部の目次](README.md)

## 片付け（`bin/cleanup`）

coordinator は `bin/cleanup` を呼ぶ。
終わった thread の片付け。
id を付けずに呼ぶと消せる / 残す thread の一覧を理由つきで出すだけで、一覧に載った id を付けて呼ぶと消す直前に判定し直して消す。
一覧と結果は、coordinator の会話の context に積もらないよう短く出す。
消せる thread には題名と、どの thread にも決まって行うこと（terminal と一時フォルダを消す、報告の写しを減らす）のほかだけを添え、残す thread は理由の種類ごとに id を並べる。
`--verbose` を付けた一覧は、消すものの全部と、残す thread の題名と理由の全文を出す。
消せるのは最後の報告が `done` で、その後に追加の依頼を受けておらず、作業中・許可待ち・エラーでなく、thread が `worktrees.txt` に記録した worktree がどれも未コミットの変更なしで、ブランチが取り込み済みの thread。
取り込み済みは、先頭のコミットが default branch の祖先か、先頭のコミットを含む PR がマージ済みのとき（`gh api graphql` を worktree 1 つにつき 1 回呼び、先頭のコミットの `associatedPullRequests` を見る。squash merge・merge commit・検証用や agent slot のように自分の PR を持たないブランチを拾い、未マージなら merge queue 中の PR を理由に添える。PR の検索（`is:pr <SHA>`）は本文やコメントで SHA に言及しただけの PR も返すので使わない）。
未マージでも、push 済み（先頭のコミットが手元のどれかのリモートのブランチに含まれ、同じ問い合わせの `object` が null でなく GitHub にもある）で先頭のコミットを含む open の PR・merge queue 中の PR が無いブランチ（試し・閉じた PR・やめた作業）は、取り込み済みと同じく消せる側に入れ、一覧と結果に「未マージ・push 済み。リモートのブランチは残る」と出す。
push していないコミット（先頭のコミットから辿れて、手元のどのリモートのブランチにも含まれないコミット）があるブランチは、どの呼び方でも「未マージ」で残す。
そのうち残す理由がそれだけの thread は、一覧の別の欄「捨てると失うコミットがある thread」に、ブランチ・失うコミットの数・件名（`git log --format='%h %s' <先頭> --not --remotes` の新しい順に 3 つまでと残りの数）を添えて出し、一覧の記録（`cleanup-listed`）に `discard <id> <先頭の SHA>...` の行で残す。
`--discard-unmerged <id>...` で呼んだときだけ、この欄に載った id を worktree・ブランチごと消す（user の承認を得てから呼ぶ。消せる thread の id つきの呼び出しとは引数で分け、互いの欄の id は断る。欄ごとに 1 回だけ使う）。
消す直前に判定し直し、ほかの理由ができた thread と、先頭のコミットが一覧のときと違う thread は消さずに理由を出す。
結果の行に捨てたブランチと先頭の SHA を出す（gc までは `git branch <ブランチ> <SHA>` で戻せる）。
消すのは記録した worktree とローカルブランチ、thread の terminal、thread の claude の一時フォルダ（Claude Code が `/tmp/claude-<uid>/<作業フォルダ>/<会話の id>/` に作る scratchpad など。セッションが終わっても数日残るため。場所が確かでないときは理由を出して残す）で、thread のフォルダは `threads/.deleted/` へ移す。
移した後に報告の写し（`reports/`）を減らす。
中身が後の写しか `report.md` にそのまま含まれる写しを消し、それでも 2 つ以上残れば project の coordinator の agent（`project.json` の `agent`。無ければ `agent/agents.json` の先頭）の「要約を 1 回作る」操作で、Claude Code では `claude -p`（haiku・ツールなし。`agent/src/claude/headless.ts`）に `summary.md`（頼まれたこと・決めたこと・結果とコミット・未確認の点や残したこと）を書かせてから、最後の写しのほかを消す。要約の操作を持たない agent では `summary.md` を作らずに写しを残し、結果の行に「この agent（<名前>）は要約を作れない」を出す。
要約に失敗したら写しは残して片付けは続ける。
`--merged` を付けると、マージ後の片付けをする（user が PR のマージを伝えたとき・`/pj:merged` を打ったときに coordinator が呼ぶ）。
判定は上と同じで、違うのは、一覧の承認を省いてその場で消すこと、取り込み済みを確かめた worktree が 1 つも無い thread（`worktrees.txt` が無い・記録した worktree がもう無い・未マージで push 済みの worktree だけ）を消さないこと、残す理由が merge queue 中の PR だけの thread は、その PR を thread の `prs.json` に「マージされたら片付ける」印つきで書き、見張りがマージを確かめたら `--pr-merged <id>`（渡した thread だけを同じ判定で消す）で消すこと。
coordinator が自分で main に取り込んだことはきっかけにしない。
消す呼び出し（id つき・`--merged`・`--handoff`・`--pr-merged`）は project のフォルダの `cleanup.lock` で 1 本ずつにする（`--pr-merged` は取れなければ待たずに終わり、ほかは最大 3 分待つ）。

`--deleted` を付けると、片付け済みの thread（`threads/.deleted/`）の写しを同じように減らす（id を付けなければ写しをいくつ消すか・要約を作るかの一覧だけを出し、一覧に載った id を付けると判定し直して処理する。`summary.md` がある thread と、写しが 1 つ以下の thread には何もしない）。
リモートのブランチは消さず、片付けた id は使い直さない。

## PR の見張り（`bin/pr-watch`）

見張りは 5 分ごとに `bin/pr-watch` で thread の PR を見る: `worktrees.txt` の worktree のうち upstream のある（push した）ブランチの PR を `gh api graphql`（GitHub の repo ごとに 1 回）で探して `threads/<id>/prs.json` に控え、マージ・マージされない close・merge queue に入った／外れた・thread が done の後の CI の失敗を、1 回の分をまとめて `[local-projects pr]` で始まる 1 行で coordinator に送る。
手元で取り込んで push した PR（merge commit の `committedViaWeb` が false。`git merge --no-ff` で取り込めば、merge commit は手元で作ったもので GitHub が作っていない）のマージは知らせない（coordinator が手元で取り込んだ PR の知らせが返ってくるだけになるため。user が coordinator を通さずに手元で取り込んだ PR も知らせない）。
マージされても片付けない（片付けは `/pj:merged` か引き継ぎのとき）。
マージ・close を扱った PR は以後見ないが、`prs.json` には残す（同じ PR を見つけ直して知らせを繰り返さないため）。
送れなかった知らせは `pr-notice-pending` に残して次に送る。
`message` が新しい thread に引き継ぐときは `prs.json` も移す。
project に umbrella があれば、thread の外の PR（クラウドの自動実装のルーチンや、thread を通さずに作った PR）も見る: 同じ 1 回の問い合わせで、gh にログインしている user が作った open の PR のうち、umbrella か、その sub-issue か、その sub-issue の sub-issue を closes する issue かブランチ名の `<番号>-` で指すものを `<project>/prs.json` に控え、見つけたら 1 回知らせ、以後はマージ・close・merge queue の出入り・CI の失敗（失敗に変わったら）を知らせ、マージ・close を知らせたら控えから消す。
thread が控えた PR（同じ `.local/local-projects/` のほかの project の thread も）と、thread の worktree のブランチの PR は控えず（upstream の無いブランチの PR はその thread の PR にする）、thread が引き継いだら記録をその thread へ移す。
