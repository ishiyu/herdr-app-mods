# Tern で local projects を使う

この文書は、Tern の上で local projects を使うためのいまの状態と、入れる手順を書く。
Tern で使う形は作っている途中で、いまは Tern だけでは project を開けない。
Herdr で使う形は動いていて、手順は [Herdr で local projects を使う](setup-herdr.md) にある。

## 目指す形

Tern で使う形では、coordinator と thread が Tern の terminal で動き、thread の一覧を Tern のプラグインで出す（#15、#32）。
`hc`（Herdr の terminal を動かす CLI）は使わない。
その前段として、中核（`core/`）が hc、Herdr、Tern のどれにも依存しない形へ移している途中（#13）で、terminal を扱う実装（host）は中核の外の `host/src/herdr/`（hc 版）と `host/src/tern/`（Tern 版）に置く予定。

## いまできること

- 中核の `pj ls <project のフォルダ> --json` が、質問の選択肢（`choices`）まで含めた一覧を出し、`pj answer <project のフォルダ> <id> --value <回答欄の文>` が回答欄の文から coordinator に送る 1 行を組む（#154、main に入っている）。Tern のプラグインが、判定の写しを持たずに一覧を描いて答えを送るための形
- Herdr（hc）で開いた project の一覧は、hc の terminal の外からも `pj ls` で読める（`HC_TERMINAL_ID` の無い環境で確かめた）。terminal の一覧（TUI）も `pj ls` と `pj attach` だけを使うので、Tern の terminal で TUI を動かせば、hc で動いている project の一覧を見られる見込み（Tern の中では確かめていない）。thread は hc で動いたままで、Herdr と hc が要る

## まだできないこと

| できないこと | 入る issue | いまの状態 |
|---|---|---|
| Tern のプラグインで thread の一覧を出し、回答欄から答えを送る | #165（#32 のプラグイン。置き場は `tern-plugin/`） | 実装中（main に無い） |
| host の実装を中核の外に出し、中核は登録ファイルから読み込む | #163 | 未着手 |
| hc に頼っていた約束（送り手の印、止めた thread の知らせなど）を中核の持ち物にする | #164（#163 の後） | 未着手 |
| Tern 版の host の読み取りと、開いた環境から host を選ぶこと | #156（#164 の後） | 未着手 |
| Tern で thread を起動し、止め、タブから外して動かす | #157 | 未着手 |
| Tern の thread へ送る | #158 | 未着手 |
| 一覧の変化を Tern のイベントから受ける | #159 | 未着手 |
| thread の終了と許可待ちを coordinator に知らせる | #160 | 未着手 |
| Tern で `pj open` すると coordinator と一覧が並び、一覧から thread の画面を開く | #161 | 未着手 |
| umbrella の進み具合の図（`/pj:overview`） | 扱う issue は無い | Herdr の描画を使うので、Tern では開かない形になる予定（#15 の本文の「分かっている差」） |

#156〜#161 は #15 の子で、#163、#164 の後に順に入る。
順番と決めたことは #15 の本文にある。

## 入れる手順（いまの分）

Tern だけで動かす手順はまだ無い。
いま入れられるのは、Herdr の形と共通の部分だけになる。

1. [Herdr で local projects を使う](setup-herdr.md) の「要るもの」のうち、node、Bun、pnpm、`jq`、`git`、`gh`、Claude Code を入れる。版は repo の直下の `package.json` の `devEngines` で決まる
2. 同じ文書の「入れる手順」の 1（repo を置く）、2（入口の `pj`）、4（決まりのファイル）をする
3. Tern を入れる。Tern の版は、#15 の実機の確かめが 1.0.4 で、#32 の試しが 1.0.2

Tern のプラグインの入れ方は、#165 が入った後にこの文書へ足す。
#32 の本文で決めた入れ方は、main の checkout の `tern-plugin/` を `tern plugin link <repo の main の checkout>/tern-plugin` で link する形で、パレットのコマンドでフォーカスしている pane の隣に一覧のブロックを開く。

## 確かめ方（いまの分）

- `pj ls <project のフォルダ> --json` が、質問のある thread に `choices` を出す
- Tern の版は `tern --version` で見る
