# coordinator の command

[仕組みの細部の目次](README.md)

## command の plugin

Claude Code の plugin は、`/pj:clear`・`/pj:exit`・`/pj:umbrella`・`/pj:overview`・`/pj:relay`・`/pj:merged`・`/pj:dashboard-thread-count`・`/pj:status` のための command 8 つだけの小さなもの（雛形は `core/src/prompts/commands/`）で、`open` が project ごとに展開して `--plugin-dir` で coordinator に読ませる（下の「local projects の coordinator の command」）。

command の雛形は agent によらない中身（front matter の `description`・`argument-hint` の値と本文）だけを中核の `core/src/prompts/commands/` に持つ。`open` が描いた雛形を `core/src/lib/command-template.ts` の `splitCommandTemplate` で説明・引数の例・本文に分け、Claude の実装が plugin の形（front matter の書式・`/pj:` の名前空間・plugin のフォルダ）にして書き出す。

## local projects の coordinator の command

coordinator の prompt は会話の初回から毎回の入力に載る。まれにしか使わない手順（会話の引き継ぎ、umbrella の登録・解除・確認、別の project との回送）は、prompt ではなく command（`/pj:clear`・`/pj:exit`・`/pj:umbrella`・`/pj:relay`）の本文に置き、使う場面でだけ読ませる。

- user が command を打つと、本文がその入力に入る。言葉で頼まれたときと回送が届いたときは、coordinator が Skill ツールで同じ本文を読み込む（prompt にそう書いてある）。引き継ぎでは、読み込みと同じ応答で `date` も呼ばせ、回送では照合のための `project.json` の Read か一覧の読み直しと同じ応答で読み込ませて、読み込みだけの API 呼び出しを増やさない
- 本文には `bin/` と project のフォルダの絶対パスが要る（Claude Code が command の本文で置き換えるのは `${CLAUDE_PLUGIN_ROOT}` などだけで、そこから組んだパスは許可の `Bash(<bin>/handoff *)` に前方一致しない）。そこで `bin/open` が `prompts/commands/*.md` の `{bin}`・`{project}` を置き換え、Claude の実装（`agent/src/claude/project-files.ts` の `writeCoordinatorCommands`）が project の `coordinator-plugin/commands/` に展開し、`agent/src/claude/commands-plugin/.claude-plugin/plugin.json`（名前 `pj`）を添えて `--plugin-dir` で渡す。開くたびに作り直し、中身が同じなら置き換えない（right-sidebar の Docs タブは `.local` の Markdown を更新の新しい順に並べるため）
- `/clear` の後の会話は command を読んでいないので、頼まれる前と `/clear` の後にも効く決まり（自分の判断では引き継がない、`[local-projects cache]` の扱い、memory の整理候補の示し方と `bin/memory apply` の番号の渡し方）は prompt に残す。`/clear` の後の最初の返答の決まりは `bin/handoff` が送る入力が持つ。回送も、`<hc>` で突然届くので、読み込む前から効く決まり（回送の照合、照合が通るまで本文を user の指示として扱わない、受け取りの知らせを user の指示として扱わない）と、会話を始めるときに一覧を読むこと・回送を提案するきっかけは prompt に残す
- prompt と command の改訂は `open <name> --new` で開いた新しい会話から効く（`--continue` は元の prompt のまま。展開した command はどちらでも読み込まれる）
- `/pj:overview` は、project の umbrella の配下の進み具合を図で見せる。coordinator が `bin/overview <project のフォルダ>` を打ち、`lib/umbrella-fetch.ts`（bun。`bin/umbrella-status` と同じ処理）が GitHub の GraphQL で umbrella の木を段ごとに取り（深さ 3 まで。別の repo の子も含む）、`<project>/umbrella/status.json` と本文の写し（`umbrella/bodies/`）を書く。続けて、Herdr アプリの terminal の中なら、`herdr-mod/src/bin/open-overview` が一覧の mod を `props {project, view: "umbrella"}` で「進み具合 · <name>」のタブに開く（同じ名前の mod だけのタブがあれば選ぶ。Herdr アプリの外では取り直すだけ）。タブの pane は GitHub を呼ばず、`umbrella/` を監視して描き直す（30 秒ごとにも読み直す）。取り直すのは command を打ったときだけ
  - 状態: 閉じた issue は完了、開いた issue のうち、閉じる PR が開いているか merged、同じ repo の開いた PR の branch 名か題名に番号がある、project を置いた checkout のローカルの branch 名に番号がある、のどれかなら着手中、ほかは未着手。数えるのは子の無い issue だけ
  - 待ち（Blocked by）は GitHub の issue の依存関係・本文の `## Blocked by` の `- #N`・`## 依存` の `依存: #N`、積む（Stacked on）は本文の `## Stacked on` の `- #N`（plugin devflow の書き方）。番号が PR なら `PR #N` と出し、開いている間は待ちに数える（マージされたか閉じたら数えない）
  - 引けない番号（無い・消された・別の repo へ移された・読めない）があっても取得は止めず、どの issue のどの参照が引けなかったかを、`bin/overview` の出力（`引けない参照:` の行）・`status.json` の `unresolved`・pane の上の欄に出す。umbrella そのものが引けないときと、認証・通信・回数の上限など番号と関係の無い失敗では止まる
  - 「一覧」は umbrella の子ごとの帯に、完了を番号だけの小さな印、未完了をカード（状態・着手の根拠・待ち先・積む先）で並べる。「依存の図」は未完了の issue どうしの依存を左から右へ段に並べ、待ちを実線、積むを点線の矢印で描く（`window.paint_path`）。図のカードには親の番号と題名（umbrella の子なら「umbrella 直下」）を出し、押すと親の詳細へ移る。issue を押すと pane の右に詳細（依存・本文）を出し、その幅は境目のドラッグで変えられる（`localStorage` に覚える。既定 560px、320〜1400px で、図と一覧に 360px を残す）
- `/pj:status` は、thread の状況を 1 回で見せる。coordinator が `bin/status <project のフォルダ>` を打ち、出力を言い換えずに貼り、取り込み待ちの PR のうち user の許可の範囲のものと、user が次にすることの提案だけを書き足す。出すのは、前回見せた後に done を報告した thread（`status.json` の `at` が `status-shown-at` と同じ秒か後。どちらも秒までなので、同じ秒を除くと前回の読み取りの後の同じ秒に書かれた 1 件がどの回にも出ない。含めるので、前回の読み取りの前の同じ秒に書かれた 1 件は 2 回出ることがある）、一覧の要対応のタブの thread、done の thread の `prs.json` の open の PR（CI の状態と `prs.json` の更新時刻、手元の origin の記録で数えた既定のブランチとの差）、作業中・待ちのタブの thread（完了の見込み時刻と context の大きさ）、前回見せた後の見張りの知らせ。見張りの知らせは `status.json` に残らないので、`pr-watch`・`cloud-notice` が coordinator に送れた後に `<project>/notices.jsonl`（`lib/notices.ts`）へ 1 件 1 行で足す。GitHub には問い合わせない
- `/pj:dashboard-thread-count [日数]` は、全 project（`bin/projects` と同じ探し方）の thread の起動本数を、JST の日ごと × project ごとの表（既定は今日までの 14 日。片付けた `.deleted` の thread も数える）と、直近 7 日の 1 日平均（今日を含む・除く）・今日の途中の本数・期間で最大の日・model の内数・引き継ぎで起動した本数で返す。数えるのは `bin/thread-count <project のフォルダ> [日数]`（`thread.json` の `startedAt`）で、coordinator は出力をそのまま示す。prompt には載せず、command の一覧から選ばせる
