# herdr-app-mods

## テスト

- `project-threads/tests/run.sh` を引数なしで手元で流さない（全件が流れ、Mac 全体が重くなる）。全件は、`main` か `tmp/` で始まるブランチに push すると GitHub Actions で流れるので、結果はそこで見る
- 手元では、変えた所に関係するテストだけを名前で絞って流す: `project-threads/tests/run.sh <テスト名の一部>`（例: `project-threads/tests/run.sh test_cleanup`）
- node のテストは手元で全部流してよい
  - `node --test project-threads/tests/*.test.mjs`
  - `node --test my-agents/tests/*.test.mjs`
  - `node --test project-threads-tui/tests/*.test.mjs`
