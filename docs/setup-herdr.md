# Herdr で local projects を使う

この文書は、[Herdr](https://herdr.dev) の Mac アプリの上で local projects を入れて、project を開くまでの手順を書く。
Herdr で使う形は、coordinator も thread も Herdr の terminal（`hc` が動かす terminal）で動き、thread の一覧を Herdr アプリの pane に出す。

Tern の上で使う手順と、Herdr で使う形との差は [Tern で local projects を使う](setup-tern.md) にある。

## 要るもの

| もの | 使うところ | 版の決め方 |
|---|---|---|
| Herdr の Mac アプリと `hc`（herdr-core） | coordinator と thread を動かす terminal、一覧の pane | Herdr の案内に従って入れる |
| Claude Code（`claude`） | coordinator と thread | 決めていない |
| Bun | `core/src/bin` の TypeScript を build せずに動かす（PATH から名前で呼ぶ） | repo の直下の `package.json` の `devEngines` |
| node | terminal の一覧（TUI）、クラウドの知らせの常駐 | 同上。TUI は 22.18 以上（`.ts` をそのまま動かす） |
| pnpm | TUI の依存、型の検査 | 同上 |
| `jq`、`git`、`gh` | 入口の `pj`、片付け、PR の見張り、umbrella | 決めていない（`gh` はログインしておく） |

node、Bun、pnpm の版は、repo の直下の `package.json` の `devEngines` に 1 か所で書いてある。
CI（`pnpm/setup`）もこの版で入れる。

## 入れる手順

### 1. repo を置く

repo を clone し、その checkout をそのまま使う（中核のスクリプトを別の場所へ写す手順は無い）。
`pj open` は、開いた checkout の `core/src/bin` の絶対パスを project の `project.json`（`coordinator.bin`）に書き、動いている coordinator と thread はそのパスでスクリプトを呼ぶ。
checkout を動かしたら、project を開き直す。

### 2. 入口の `pj` を PATH から呼べるようにする

```bash
alias pj=<この repo>/core/src/bin/pj
```

`pj` は symlink から呼んでも、symlink の先の `bin/` を使う。
`pj open <引数>` は `bin/open <引数>` と同じ。

Claude のアカウント（設定フォルダ）を project ごとに使い分けるときは、アカウントごとに開く関数を作る。

```bash
pj-sub() { pj open "$1" --config-dir <設定フォルダの絶対パス> "${@:2}"; }
```

設定フォルダは、先に `CLAUDE_CONFIG_DIR=<パス> claude auth login` でログインして作っておく。
決まりの詳細は [起動の設定](reference/launch-settings.md) の「local projects の Claude のアカウント（設定フォルダ）」にある。

### 3. Herdr の一覧の mod を置く

```bash
herdr-mod/install.sh
herdr-app check ~/.config/herdr-app/mods/local-projects
```

`install.sh` は、一覧の mod を `~/.config/herdr-app/mods/local-projects/` に実体として写す（`herdr-app-config/install.sh` からも呼ばれる）。
Herdr の mod は自分のフォルダの外を import できないので、`herdr-mod/src` の `main.js`、`umbrella-view.js`、`mod.json`、`package.json` と、それが import する中核の `core/src` の `state.js`、`answer.js`、`question-view.js`、`umbrella-model.js` を 1 つのフォルダに平らに写す（写すファイルの一覧はスクリプトの中に 1 か所で持つ）。
置き先にあって写すものに無いファイルは消す（Herdr が書く `*.d.ts` と `jsconfig.json` は残す）。
置き場は `HERDR_APP_HOME`（既定 `~/.config/herdr-app`）で変えられる。

中核の一覧の判定を直したら、置き直すまで Herdr の一覧は古い判定のまま動く。
repo を `git pull` したら `install.sh` を流し直す。

### 4. 決まりのファイルを置く（任意）

coordinator と thread が user に聞かずに進めてよい操作と、確認する操作を、user が手でファイルに書ける。
無くても project は動く。
新しい project を作るとき、`pj open` はその repo に repo 固有のファイルが無ければ雛形を置く。
全 project 共通のファイルは手で作る。

```bash
mkdir -p ~/.config/local-projects
cp core/src/templates/coordinator-rules.md core/src/templates/thread-rules.md ~/.config/local-projects/
```

既にある repo と、project を置いていない repo のファイルも手で作る。

```bash
mkdir -p <repo>/.local/local-projects
cp core/src/templates/repo-coordinator-rules.md core/src/templates/repo-thread-rules.md <repo>/.local/local-projects/
```

ファイルごとの対象と書き方は [「自律的にやってよいこと」「確認すること」](reference/rules.md) にある。

### 5. terminal の一覧（TUI）を入れる（任意）

Herdr アプリの一覧の pane とは別に、同じ一覧を terminal の中で出す画面がある。

```bash
pnpm -C tui install
node tui/src/main.ts <project のフォルダ>
```

依存は `tui/package.json` で版を固定し、`tui/pnpm-lock.yaml` を git に入れている。
キーと画面は [thread の一覧](reference/list.md) の「local projects の一覧を terminal で開く（tui）」にある。

## project を開く

Herdr アプリの terminal で、project を置きたい repo の中から開く。

```bash
pj open <名前>
```

- project は打った repo の `<repo>/.local/local-projects/<名前>/` に置き、無ければ作る。`.local/` は repo の `.gitignore` に入れておく
- 開いた terminal で coordinator（対話の claude）が起動し、右に thread の一覧の pane が開く
- 前回の会話を引き継がずに開くときは `pj open <名前> --new`。coordinator の prompt の改訂を効かせるときもこれで開き直す
- 同じ project の coordinator が別の terminal で動いているときは、何も書き換えずに断り、その terminal の番号を出す。そちらへ移るか、そちらで `/pj:exit` で終えてから開き直す
- project の `CLAUDE.md` にほかのファイルを `@` で取り込むと、thread が起動時に許可の確認で止まる

`pj open` は hc の terminal の中（環境変数 `HC_TERMINAL_ID` がある）でだけ動く。
一覧の pane を開くのは Herdr アプリの terminal の中（環境変数 `HERDR_SESSION` がある）だけで、それ以外では一覧を開かない旨を出して coordinator の起動はそのまま進める。

## 確かめ方

1. `herdr-app check ~/.config/herdr-app/mods/local-projects` がエラーを出さない
2. `pj open <名前>` の後、coordinator が起動し、右の pane に一覧（要対応、作業中、待ち、対応完了のタブ）が出る
3. 別の terminal で `pj ls <repo>/.local/local-projects/<名前>` が、タブ、見出し、id、題名、要約の見出し行を出す（thread がまだ無ければ見出し行だけ）
4. coordinator に作業を頼んで thread が起動すると、一覧に行が足される

## 使い方の入口

- coordinator の command（`/pj:clear`、`/pj:exit`、`/pj:status` など）は [coordinator の command](reference/commands.md)
- 入口の `pj` のサブコマンド（`pj ls`、`pj status`、`pj attach` など）は [入口 `pj`](reference/pj.md)
- そのほかの振る舞いの細部は [仕組みの細部の目次](reference/README.md)
