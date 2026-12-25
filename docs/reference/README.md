# local projects の仕組みの細部

local projects の振る舞いの細部を、話題ごとのファイルに分けて書く。

入れ方は [Herdr で local projects を使う](../setup-herdr.md) と [Tern で local projects を使う](../setup-tern.md) にある。

## 全体像

local projects は、1 つの依頼を複数の Claude Code に分けて進めるための一式（mod とスクリプトと prompt）。

repo の `.local/local-projects/<name>/` を 1 つの project とし、user と話す coordinator（対話の claude）が、作業を thread（herdr-core の別の terminal で動く claude）に任せる。

振る舞いは `prompts/coordinator.md` と `prompts/thread.md` で決まる。

prompt と command の雛形は agent によらない手順の文だけを持ち、Claude Code に固有の語と段落（プログラムの名前・ツールの名前・`/clear` などの操作・`CLAUDE.md` など）は `{agent:<キー>}` の印にして、`core/src/bin/render-prompt.ts` の `expandPartMarks` が Claude の実装（`agent/src/claude/terms.ts`）の値を差し込む。coordinator の prompt の `{monitor_lines}` の行には、監視の部品（`monitor/src/claude-cloud/monitor.ts` の `coordinatorPromptLine`）が返す行が入る。

## ファイルの一覧

| ファイル | 話題 |
|---|---|
| [open.md](open.md) | project を開く（`pj open`）と、coordinator の terminal の子として動く見張り |
| [threads.md](threads.md) | thread の起動・追加の依頼・報告、完了の報告の欄、報告の印、並行して動く thread |
| [questions.md](questions.md) | user の判断が要るときの質問のファイルと回答欄 |
| [cleanup.md](cleanup.md) | 終わった thread の片付けと、PR の見張り |
| [handoff.md](handoff.md) | coordinator の会話の引き継ぎ（`/pj:clear`・`/pj:exit`）と project memory の整理 |
| [cache.md](cache.md) | prompt cache が切れたときの引き継ぎ、引き継ぎの提案、cache の延長 |
| [commands.md](commands.md) | coordinator の command（`/pj:*`） |
| [relay.md](relay.md) | 別の project の coordinator への回送と project の一覧 |
| [umbrella.md](umbrella.md) | umbrella の登録と次の一手 |
| [cloud-watch.md](cloud-watch.md) | クラウドのセッションの知らせの常駐 |
| [list.md](list.md) | thread の一覧（Herdr の一覧の mod と terminal の一覧（TUI）） |
| [pj.md](pj.md) | 入口 `pj` のサブコマンド |
| [host.md](host.md) | 中核と hc・Herdr アプリの境目、書きかけの待ちと許可待ちの断り、coordinator からの送信の印 |
| [rules.md](rules.md) | 「自律的にやってよいこと」「確認すること」のファイル |
| [launch-settings.md](launch-settings.md) | coordinator と thread の起動の設定（auto-memory・connector・アカウント・model・テレメトリ・skill の一覧・MCP・Chrome・常駐の thread・Artifact） |

## project を置く repo について

`.local/` は repo の `.gitignore` に入れておく。
project の `CLAUDE.md` にほかのファイルを `@` で取り込むと、thread が起動時に許可の確認で止まる。

## テスト

テストは `core/tests/run.sh`（`hc`・`claude`・`herdr-app`・`gh`・`curl`・`security` を偽物に差し替える。`jq` と `node` と `bun` と `git` が要る）。
