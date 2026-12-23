# herdr-app-mods

## テスト

- `project-threads/tests/run.sh` を引数なしで手元で流さない（全件が流れ、Mac 全体が重くなる）。テストは GitHub Actions で流れるので、結果はそこで見る
  - `main` に push すると全件が流れる
  - `tmp/` で始まるブランチに push すると、main から分かれた後の変更に関係するテストだけが流れる。何が選ばれるかは `node project-threads/tests/select-tests.mjs origin/main` で見られる
  - テストが読まない md（`project-threads/` の外の md。README.md を除く）だけの変更では動かない
  - 一覧の画面のテスト（`project-threads-tui/tests/`）は、テストの選び方に依らず、動いた run で毎回全件が流れる（Linux の job `tui`）
- 手元では、変えた所に関係するテストだけを名前で絞って流す: `project-threads/tests/run.sh <テスト名の一部>...`（例: `project-threads/tests/run.sh test_cleanup`）
- node のテストは手元で全部流してよい
  - `node --test project-threads/tests/*.test.mjs`
  - `node --test my-agents/tests/*.test.mjs`
  - `node --test project-threads-tui/tests/*.test.mjs`
