# local-projects

## テスト

- `core/tests/run.sh` を引数なしで手元で流さない（全件が流れ、Mac 全体が重くなる）。テストは GitHub Actions で流れるので、結果はそこで見る
  - `main` に push すると全件が Linux の job（`test-linux`、build した bash 3.2.57）で流れる。続けて push すると、前の push の run は止まり、最後の push の run だけが流れる
  - macOS の job（`test`）の全件は、週 1 回の定期実行（月曜 04:23 日本時間）と手での実行（`gh workflow run local-projects-tests.yml --ref <ブランチ>`。`-f runner=linux` で Linux）だけで流れる。macOS でだけ起きる不具合には最大 1 週間遅れて気づく
  - `tmp/` で始まるブランチに push すると、main から分かれた後の変更に関係するテストだけが流れる。何が選ばれるかは `node core/tests/select-tests.ts origin/main` で見られる
  - テストが読まない md（`core/`・`tui/`・`herdr-mod/` の外の md。README.md を除く）だけの変更では動かない
  - 一覧の画面のテスト（`tui/tests/`）は、テストの選び方に依らず、動いた run で毎回全件が流れる（Linux の job `tui`）
- 手元では、変えた所に関係するテストだけを名前で絞って流す: `core/tests/run.sh <テスト名の一部>...`（例: `core/tests/run.sh test_cleanup`）
- 単体テストは手元で全部流してよい
  - `bun test core/tests`（中核。`core/tests/*.test.mjs`・`*.test.ts`）
  - `node --test tui/tests/*.test.ts`
  - `bun test host/tests`（host の実装。`host/src/<名前>/`）
  - `bun test agent/tests`（agent の実装。`agent/src/<名前>/`）
  - `bun test monitor/tests`（監視の部品の実装。`monitor/src/<名前>/`）
- 中核の bin の TypeScript の型の検査: `pnpm -C core install` の後に `pnpm -C core typecheck`
- 一覧の画面（`tui/`）の型の検査: `pnpm -C tui install` の後に `pnpm -C tui typecheck`
- host の実装（`host/`）の型の検査: `pnpm -C host install` の後に `pnpm -C host typecheck`
- agent の実装（`agent/`）の型の検査: `pnpm -C agent install` の後に `pnpm -C agent typecheck`
- 監視の部品（`monitor/`）の型の検査: `pnpm -C monitor install` の後に `pnpm -C monitor typecheck`
