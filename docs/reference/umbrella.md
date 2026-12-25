# umbrella と次の一手

[仕組みの細部の目次](README.md)

## umbrella の登録

project の umbrella（project の作業をまとめる親 issue）は、coordinator が user に頼まれて `bin/umbrella <project のフォルダ> <owner/repo#番号 か issue の URL>`（外すときは `--clear`）で登録する。
user は言葉で頼むほか、`/pj:umbrella <owner/repo#番号 か issue の URL>`・`/pj:umbrella --clear` を打ってもよい（引数なしの `/pj:umbrella` はいまの登録を伝える）。
名前空間の `pj:` は省けない（`/umbrella …` は command にならない）。
`gh issue view` で読めることと、project を置いた checkout の repo の issue であることを確かめてから、`project.json` の `umbrella` と `umbrellaTitle`（登録した時点の題名）に書き、一覧のヘッダに `owner/repo#番号 題名` を出す。

## 次の一手（`bin/next-actions`）

coordinator は user に次の一手を聞かれたときと作業の区切りに `bin/next-actions <project のフォルダ>` を呼び、project を置いた checkout で作者の plugin `devflow` の skill `/next-actions <番号>` を project の coordinator の agent（`project.json` の `agent`。無ければ `agent/agents.json` の先頭）の「次の一手を 1 回回す」操作で、Claude Code では `claude -p`（`agent/src/claude/headless.ts`。plugin を `--settings` で有効にする・haiku・読み取りのツールだけ・MCP なし・セッションを残さない・10 分で打ち切り・同時に 1 本）で 1 回回して、AFK と HITL の行を受け取る。操作を持たない agent では「この agent（<名前>）では next-actions を使えません」で止まる（終了コード 1）。
報告の全文は project の `next-actions.md` に残し、失敗したときは前のものを残す。

umbrella の配下の進み具合の図（`/pj:overview`）は [commands.md](commands.md) にある。
