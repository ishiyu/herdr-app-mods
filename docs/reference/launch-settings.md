# coordinator と thread の起動の設定

[仕組みの細部の目次](README.md)

## Artifact ツールの遅延ロード

Artifact ツールを遅延ロード（名前だけ載せ、使うときに `ToolSearch` で定義を読み込む）にする Claude Code の plugin（`agent/src/claude/defer-artifact/`。hooks module の `tool.describe` で `isDeferred` を返す）も同梱し、coordinator と thread の起動に `--plugin-dir` で渡す。
置き方は会話を始めたときに決まるので、再開した会話は始めたときのまま。

## local projects の thread と auto-memory

thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）は `--settings` に `autoMemoryEnabled: false` を渡し、auto-memory（Claude Code が repo ごとに `~/.claude/projects/<名前>/memory/` に書き溜めるメモ）を切る。thread は auto-memory に書かず（学びは project memory に書く）、要る場面でだけ索引を読めばよいのに、切らないと索引（zumen-engine で約 10k トークン）が毎回の入力に載るため。coordinator・通常のセッション・`claude -p` の子は切らない。

同じ `--settings` に `promptSuggestionEnabled: false` も渡し、次の入力の候補（prompt suggestion）を切る。thread の入力は coordinator が送るので候補は使われないのに、ターンごとに候補を作る呼び出しが走るため。coordinator は user が打つので切らない。

- `start` は thread の prompt に、project を置いた repo の auto-memory の索引（`memory/MEMORY.md`）のパスを書き、DB・本番・環境の停止・デプロイ・CI の癖に触れるときに読ませる。フォルダの名前は、元の checkout（worktree なら main の側）のパスの英数字以外を `-` にしたもの。索引が無い repo では、その行を書かない
- coordinator は起動時に索引を読み込んでいるので、効きそうなメモを brief の「関係する memory」に挙げる
- 効くのは新しく起動した thread から。切る前に起動した会話を `message` で再開すると、system prompt は起動時のまま（索引を読む行が無い）で、会話の冒頭に入った索引は履歴に残る

## local projects の thread の claude.ai の connector

claude.ai の connector（Datadog・Slack・Claude Docs など）は、使わない会話でも、遅延ツールの名前の一覧（Datadog だけで約 500 件）と MCP の指示が毎回の入力に載り、thread から起動する subagent にも載る。coordinator は常に切る（`bin/open` が `--settings` に `disableClaudeAiConnectors: true` を渡す）。thread は使う project があるので、project ごとに決める。

- 設定は `project.json` の `threadConnectors`。`false` なら、thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）で `--settings` に `disableClaudeAiConnectors: true` を足す。`true` か欄が無ければ切らない
- `bin/open` が新しく作る project は `false`（切る）から始まる。欄の無い project（この設定ができる前に作ったもの）は読み込むままで、開き直しても欄に触れない
- 変えるのは `bin/connectors <project> on`（読み込む。`true` を書く）・`off`（切る。`false` を書く）。値を省くといまの値を出し、欄が無ければそう出す。coordinator が user に頼まれて呼ぶ
- 効くのは次に起動・再開する thread から。動いている thread は起動時の設定のまま。再開した会話では connector のツールは使えなくなるが、会話の冒頭に入った名前の一覧は履歴に残るので、入力が減るのは新しく起動した thread から
- 切った project の thread と subagent は connector を使えない。coordinator は、使う作業を頼む前に `on` にするか user に聞く

## local projects の Claude のアカウント（設定フォルダ）

1 台の Mac で 2 つの Claude アカウントを使い分けるときは、アカウントごとに Claude Code の設定フォルダを分け（`CLAUDE_CONFIG_DIR`）、project ごとにどちらで動かすかを決める。coordinator・thread・その Bash から起動する `claude -p`（`next-actions`・`cleanup` の要約。coordinator の agent が Claude Code のときの実装、`agent/src/claude/headless.ts`）が同じアカウントで動き、費用と利用の上限もそのアカウントに付く。

- 設定は `project.json` の `claudeConfigDir`（設定フォルダの絶対パス）。欄が無ければ既定のアカウント（`~/.claude`）
- 決めるのは `bin/open <name> --config-dir <絶対パス>`（作るときも、既にある project でも）。既定のアカウントに戻すときは `--config-dir default`。省くと `project.json` の値のまま開く。フォルダは先に `CLAUDE_CONFIG_DIR=<パス> claude auth login` でログインして作っておく
- `~/.claude` を `--config-dir` に渡すと断る。Claude Code は `CLAUDE_CONFIG_DIR` があると Keychain の認証の項目の名前をフォルダのパスから作るので、既定のフォルダを明示するとログインが見えなくなる。同じ理由で、値は渡したパスの文字列のまま書く（symlink を解かない）
- `bin/open` は、値があれば `CLAUDE_CONFIG_DIR` を付け、無ければ外してから coordinator を起動する。open を打った terminal の環境（`cc-use` などで付けた値）には左右されない
- thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）は、値があれば `hc run` の argv の頭に `env CLAUDE_CONFIG_DIR=<値>` を付ける。`hc run` は呼び出し元の環境変数を子に渡さないため。`env` は claude を exec するので、`hc get` の前面のプロセスは claude のまま。値が無ければ付けない
- 会話の記録・auto-memory の索引・skill の一覧を読むスクリプト（`start`・`message`・`report`・`watch`・`cleanup`・`handoff`）は、起動するとまず `project.json` の値を `CLAUDE_CONFIG_DIR` に入れる。見張りと handoff の補助は `hc run` で起動され、coordinator の環境を受け取らないため
- 変えた値が効くのは、開き直した coordinator と、次に起動・再開する thread から。動いている thread は前のアカウントのまま動く。前の coordinator の会話は前の設定フォルダの `projects/` にあるので、2 つのフォルダで `projects/` を共有していなければ `--new` で開く

## local projects の coordinator と thread の Opus の版

coordinator と opus の thread は、Opus 5.5（`claude-opus-5-5`）・effort high で動く。`--model opus` は Claude Code が決める最新の Opus を指すので、`bin/open`（coordinator）と thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）が `--settings` の `env` に `ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-5` を渡して、opus の指す先を 5.5 に固定する。

- 値は `agent/src/claude/launch.ts` の `PINNED_OPUS_MODEL` に書く。coordinator の起動（`core/src/bin/open.ts`）と thread の起動の `start`・`message` が使う
- `--model opus` と `thread.json` の `model`（`opus`）は変えない。`start` の `--model` が受け付ける値、effort の組、一覧と `thread-count` の model の表示はそのまま
- sonnet の thread にも同じ env を渡すが、この env は opus の指す先だけを変えるので、sonnet の版は変わらない
- `--settings` の `env` は、coordinator と thread が Bash で起動したプロセスにも引き継がれる。`next-actions`・`cleanup` の `claude -p`（haiku）も受け取るが、haiku の版は変わらない。coordinator・thread が Bash で `claude --model opus` を起動すると、その claude も 5.5 で動く
- 効くのは、開き直した coordinator と、次に起動・再開する thread から。model が変わったターンは会話の cache を読めず、会話の全体を書き直す分だけ費用が増える（取り込んだ後に開き直した coordinator と、再開した thread の最初のターン）
- 新しい Opus に戻すときは、`PINNED_OPUS_MODEL`（`agent/src/claude/launch.ts`）の値を変えるか、同じファイルの `threadLaunchSettings`・`coordinatorLaunchOf` の `env` から `ANTHROPIC_DEFAULT_OPUS_MODEL` を消す

## local projects の coordinator・thread のテレメトリの属性

coordinator・thread の claude と `next-actions` の `claude -p` には、`--settings` の `env` で `OTEL_RESOURCE_ATTRIBUTES` を渡す（`core/src/lib/otel.ts`）。鍵は `local_projects.project`（project の名前）と、`local_projects.role`（`coordinator`・`next-actions`）か `local_projects.thread`（thread の id）。テレメトリを送る手元で、thread・coordinator の会話を手元の対話の会話と見分けるのに使う（dot-claude の `scripts/telemetry/query.sh` が読む）。テレメトリを送らない環境では使われない

## local projects の thread の skill の一覧

skill の一覧（名前と説明）は、会話の毎回の入力に載る。thread の起動（`bin/start`、`bin/message` の再開と引き継ぎ）では、user が説明を残すと決めた skill のほかは説明を外して名前だけにする（`--settings` の `skillOverrides` に `"name-only"` を渡す）。新しく足した skill は、何もしなくても名前だけで載る。coordinator は別の一覧で同じことをする（下の「local projects の coordinator の skill の一覧と MCP」）。thread でも coordinator でもない会話は変えない。

- 説明を残す skill は `~/.config/local-projects/thread-skills.txt` に、1 行に 1 つ skill の名前で user が手で書く。`#` から後ろと空行は読まない。名前は skill のフォルダの名前で、claude.ai から同期される skill は `anthropic-skills:<名前>`。名前が 1 つも無ければ、どの skill も名前だけになる。ファイルが無ければ、thread の起動のときに雛形（`agent/src/claude/templates/thread-skills.txt`）から作る
- 説明を戻すときは名前の行を足し、名前だけにするときは行を消すか行頭に `#` を付ける。効くのは次に起動・再開する thread から。動いている thread は起動したときのまま
- `skillOverrides` には全部をまとめて名前だけにする書き方が無い（キーは skill の名前の完全一致だけ）ので、起動のたびに thread から見える skill の名前を集め、一覧に無いものを 1 つずつ渡す。集めるのは、user の skill（`~/.claude/skills/<名前>/SKILL.md`）、claude.ai から同期した skill（`~/.claude/skills/synced/<バケット>/<名前>/SKILL.md`）、thread のフォルダから git の最上位までの `.claude/skills/<名前>/SKILL.md`（claude が起動時に読む範囲）と、下の覚えた名前
- Claude Code の組み込みの skill（`dataviz` など）はファイルから列挙できないので、thread の会話の記録の skill の一覧に出た名前を `~/.local/state/local-projects/thread-skill-names.txt` に覚え、次の thread から名前だけにする。Claude Code の更新で増えた組み込みの skill は、それを初めて見る thread でだけ説明つきで載る。起動の後に読まれる skill（作業中に開いた下のフォルダの `.claude/skills`）は、起動のときに集められないので説明つきで載る
- 名前だけの skill を thread が説明を見て選ぶことは無くなる。名前を指定すれば Skill ツールで呼べるので、coordinator は thread に使わせたい skill の名前を brief に書く（prompt の指示）
- user 設定（`~/.claude/settings.json`）の `skillOverrides` に書いた skill は渡さない。`--settings` の値が skill ごとに勝つので、渡すと user 設定で隠した skill（`user-invocable-only`・`off`）が一覧に出てしまう。plugin の skill（`glane:run` など）には `skillOverrides` が効かず、説明つきのまま
- skill の一覧には文字数の上限（約 23k 文字）があり、超えると一部の skill の説明が落ちる。名前だけにして空いた分には、落ちていた説明が戻るので、上限に当たっている repo ほど入力の減り方は小さい

## local projects の coordinator の skill の一覧と MCP

coordinator は調べる作業を thread に任せるので、skill を説明から選んで使うことも、MCP のツールを使うこともほぼ無い。それでも skill の一覧の説明と MCP の指示・遅延ツールの名前は毎回の入力に載る。`bin/open` は、skill の説明を外し、MCP を読まずに coordinator を起動する。

- skill: user が説明を残すと決めた skill のほかは名前だけにする（`--settings` の `skillOverrides`）。一覧は thread 用とは別の `~/.config/local-projects/coordinator-skills.txt`（書き方は thread 用と同じ。無ければ開くときに雛形 `agent/src/claude/templates/coordinator-skills.txt` から作る。雛形は名前が 0 件で、どの skill も名前だけになる）。thread 用の一覧は repo の skill の説明を残すので、共有すると coordinator の一覧がほとんど減らない。名前の集め方・user 設定の `skillOverrides` の扱い・plugin の skill に効かないことは thread と同じ（集める起点は coordinator の作業フォルダ）
- 名前だけの skill も、user が `/<名前>` で打てば動き、coordinator が名前を指定すれば Skill ツールで呼べる（hook が起動させる `session-goal` など）。`/pj:*` は plugin の command なので説明つきのまま
- 一覧のファイルを読めない・雛形から作れないときは、project を作らず coordinator も起動せずに止め、対応を出す
- MCP: `--strict-mcp-config` を渡し、repo の `.mcp.json`（coordinator の作業フォルダ `.local/local-projects/<name>` から上へたどって読まれる。zumen-engine の Datadog・Terraform）・user と plugin の MCP を読まない。mod が登録する easel（グラフ）は残る。thread の起動は coordinator の引数を受け継がないので、thread はこれまでどおり MCP を読む
- 効くのは、この版の `open` で起動した claude の新しい会話（`--new` で開いた会話と、`/clear` の後の会話）から。`--continue` で開き直した会話は、skill の一覧が始めたときのまま（説明つき）で、MCP のツールは使えなくなるが冒頭に入った名前の一覧と指示は履歴に残るので、入力は減らない（削除の知らせの分だけ少し増える。cache はそのまま使われる）。動いている coordinator は起動したときの引数のままなので、一度終えて `open` で開き直す

## local projects の thread の Claude in Chrome

Claude in Chrome（ブラウザの操作）は、使わない会話でも system prompt の節・MCP の指示・遅延ツールの名前 20 件が毎回の入力に載る。thread でブラウザを使うのは画面を確かめる作業（PR 環境の QA など）に限られるので、thread は既定で切り、要る thread だけ起動のときに有効にする。coordinator は常に切る（`bin/open` が `--no-chrome` を渡す）。

- `bin/start <project> <題名> <brief> [--model opus|sonnet] [--chrome]`。`--chrome` を付けると `--chrome`、付けないと `--no-chrome` を claude に渡す（user の既定 `claudeInChromeDefaultEnabled` に左右されないよう、どちらも明示する）。指定は `thread.json` の `chrome`（true / false）に残る
- `bin/message` の再開と引き継ぎは `thread.json` の `chrome` で起こす。欄の無い thread（この指定ができる前に起動したもの）は、起動のときに user の既定で有効だったので有効で起こし、起こした値を欄に書く（再開で切っても会話の冒頭に入った Chrome の分は履歴に残って入力は減らず、ブラウザを使う途中の作業を壊すため）
- 付け忘れた thread は `bin/message <project> <id> --chrome <本文>`（`--file` も可）で戻す。claude が止まっていれば同じ会話を `--resume … --chrome` で再開し、動いていれば止めてから再開する（動いている claude の Chrome は後から変えられない）。作業中・許可の確認の待ち・入力欄に人の書きかけ（退避を含む）があるときは止めずに失敗し、出力に対応を書く。ターンを終えてバックグラウンドのコマンドだけが動いている（hc の状態は working）ときは、user が thread の画面で /exit して送り直す出口を出す。入力欄が claude の出した次の入力の候補なら止める（Ctrl+S で退避されないことで見分ける。入力欄が 1 分変わらなくなってから押し、書きかけだったらもう一度押して戻す）。`thread.json` の `chrome` を true にするので、以後の再開と引き継ぎも有効になる。出力の末尾に「（Chrome を有効にした）」が付く
- `--no-chrome` で始めた会話を `--chrome` で再開すると、遅延ツールの名前 20 件・MCP の指示・skill の一覧の `claude-in-chrome` の行が足され、ツールが使える（逆に `--no-chrome` で再開すると外れる）。system prompt の「Claude in Chrome browser automation」の節は、再開が起動のときの system prompt で続けるので戻らない
- thread の prompt は、画面の確認に Chrome のツールが要るのに無いとき、確認を省かずに `blocked` で報告させる。coordinator の prompt は、ブラウザで画面を確かめる作業に `--chrome` を付けることと、報告を受けたら `message --chrome` で戻すことを持つ
- 効くのは新しく起動した thread から。prompt の 2 行は、coordinator は `open <name> --new` で開き直した会話から、thread は新しく起動したものから効く

## local projects の常駐の thread の起動

アラートの見張りのように、決まった手順を定期実行で繰り返す常駐の thread は、会話が大きくなるたびに新しい thread に作り直す。起動した時点の入力が大きいほど作り直しが早まるので、使わない skill の一覧とツールを読み込まない起動の形を選べるようにする。付けない thread の起動は変わらない。

- `bin/start <project> <題名> <brief> [--model opus|sonnet] [--lean]`。`--chrome`・`--repo` と一緒に付けられる。指定は `thread.json` の `lean`（true / false）に残る
- 読み込まないもの: Skill ツールと skill の一覧、Agent ツールと agent の一覧、AskUserQuestion、claude-artifacts の MCP。`--disallowedTools` に `Skill`・`Agent`・`AskUserQuestion`・`Artifact` を足して外す。Claude Code は `Artifact` の deny があると claude-artifacts の MCP server をつながないので、claude.ai の connector を残したまま外せる
- 使わない指定: `--strict-mcp-config` はほかの MCP まで、`--bare` は報告の hook まで切る。`--disable-slash-commands` は、`message` が user に案内する `/exit` まで効かなくする
- 残るもの: Read・Bash・Edit・Write・ToolSearch・Cron のツール、CLAUDE.md と rules、報告の hook、SessionStart の hook。claude.ai の connector を読み込むかは、これまでどおり project の `threadConnectors` に従う
- できなくなること: thread が skill を呼ぶこと（brief に名前を書いても呼べない）、subagent への委譲、選択肢つきの質問、Artifact の公開。要る作業は、付けずに起動した別の thread に頼む
- `bin/message` の再開と引き継ぎは、`thread.json` の `lean` と同じ形で起こす。欄の無い thread（この指定ができる前に起動したもの）はいつもの形で起こす。起動した後に形を変えるオプションは無い
