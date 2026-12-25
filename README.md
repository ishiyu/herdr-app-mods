# local-projects

local projects は、1 つの依頼を複数の Claude Code に分けて進めるための一式（スクリプトと prompt と一覧の画面）。
repo の `.local/local-projects/<名前>/` を 1 つの project とし、user と話す coordinator（対話の claude）が、作業を thread（別の terminal で動く claude）に任せる。

## 何をするものか

- user は coordinator とだけ話す。coordinator は依頼を thread に分けて起動し、thread は区切りごとに coordinator へ報告する
- thread の一覧を画面に出し、要対応（許可待ち、エラー、あなた待ち、行き詰まり）、作業中、待ち、対応完了のタブに分ける
- user の判断が要る件は、coordinator が質問のファイルに書き、user は一覧で読んで回答欄から答えを返せる
- 終わった thread の片付け、PR の見張り、prompt cache が切れる前の延長と引き継ぎのスクリプトを持つ

## 入れ方

使う terminal に合わせて、どちらかを読む。

| 使う terminal | 状態 | 読む文書 |
|---|---|---|
| [Herdr](https://herdr.dev) の Mac アプリ | 動いている | [Herdr で local projects を使う](docs/setup-herdr.md) |
| Tern | 作っている途中（いまは Tern だけでは project を開けない） | [Tern で local projects を使う](docs/setup-tern.md) |

## フォルダ

| フォルダ | 中身 |
|---|---|
| [core/src](core/src/) | 中核。`bin/` のスクリプト（入口の `pj`、`open` など）、prompt、雛形、plugin、一覧の判定（`state.js`、`answer.js`、`question-view.js`、`umbrella-model.js`） |
| [core/tests](core/tests/) | 中核のテスト（`run.sh` と、`bun test` で流す単体テスト） |
| [host](host/) | coordinator・thread を動かす terminal の側（host）の実装。hc 版は `src/herdr/`、Tern 版（読み取りと送信だけ）は `src/tern/`。`pj open` が開いた terminal から `hosts.json` の実装を選んで project.json に記録し、ほかのコマンドはその記録で選ぶ。実装は中核の `core/src/lib/host-api.ts` だけを実行時に使う（[host](docs/reference/host.md)）。テストは `tests/`（`bun test host/tests`） |
| [agent](agent/) | coordinator・thread として動く agent の実装。Claude Code 版は `src/claude/`。中核は `agents.json` の先頭の実装を読み込み、実装は中核の `core/src/lib/agent-api.ts` だけを実行時に使う（置き場の説明は [中核と hc・Herdr アプリの境目](docs/reference/host.md)）。テストは `tests/`（`bun test agent/tests`） |
| [monitor](monitor/) | 見張りの部品。claude.ai のクラウドのセッションの見張りは `src/claude-cloud/`、報告の遅れと止まりの知らせは `src/overdue/`、thread の終了と許可待ちの知らせ（親に自分で知らせない host のとき）は `src/parent-notes/`（どちらも中核の見張りが周期ごとに回す）。中核は `monitors.json` の登録の全部を読み込み、部品は中核の `core/src/lib/monitor-api.ts` だけを実行時に使う（[クラウドのセッションの知らせの常駐](docs/reference/cloud-watch.md)）。テストは `tests/`（`bun test monitor/tests`） |
| [tui](tui/) | terminal の中で動く一覧（[thread の一覧](docs/reference/list.md) の「local projects の一覧を terminal で開く（tui）」） |
| [herdr-mod](herdr-mod/) | Herdr アプリの一覧の mod（`src/`）と、Herdr の画面を開く処理（`src/bin/`）と、mod を置くスクリプト（`install.sh`） |
| [tern-plugin](tern-plugin/) | Tern の中で thread の一覧を出し、回答欄から答えを送るプラグイン（[Tern で local projects を使う](docs/setup-tern.md) の「一覧のプラグイン（tern-plugin）」） |
| [docs](docs/) | 導入方法と、仕組みの細部（[docs/reference](docs/reference/README.md)） |

## 仕組みの細部

thread の起動と報告、質問、片付け、prompt cache の延長、回送、起動の設定などの振る舞いは、話題ごとのファイルに分けて [docs/reference](docs/reference/README.md) に書いた。

## 開発

- テストの流し方は repo の `CLAUDE.md` の「テスト」にある。`core/tests/run.sh` は `hc`、`claude`、`herdr-app`、`gh`、`curl`、`security` を偽物に差し替えて動く
- 中核の bin の TypeScript の型の検査は `pnpm -C core install` の後に `pnpm -C core typecheck`（`tsc --noEmit`。対象は `core/tsconfig.json`）
- host の実装の型の検査は `pnpm -C host install` の後に `pnpm -C host typecheck`（対象は `host/tsconfig.json`。中核の `core/tsconfig.json` は `host/` を含まない）
- agent の実装の型の検査は `pnpm -C agent install` の後に `pnpm -C agent typecheck`（対象は `agent/tsconfig.json`。中核の `core/tsconfig.json` は `agent/` を含まない）
- 監視の部品の型の検査は `pnpm -C monitor install` の後に `pnpm -C monitor typecheck`（対象は `monitor/tsconfig.json`。中核の `core/tsconfig.json` は `monitor/` を含まない）
- terminal の一覧（TUI）の型の検査は `pnpm -C tui install` の後に `pnpm -C tui typecheck`
