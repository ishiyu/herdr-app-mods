#!/usr/bin/env bash
# Herdr アプリの一覧の mod を ~/.config/herdr-app/mods/local-projects/ へ実体としてコピーする。
#
# Herdr の mod は自分のフォルダの外を import できないので、herdr-mod/src の描画と、それが import する中核の一覧の判定
# （core/src）を 1 つのフォルダへ平らに写す。symlink にしないのは、Herdr のフォルダ監視が symlink の先を追わず、
# リンク先を編集してもホットリロードされないため（herdr-app-config/install.sh と同じ）。
# 監視して置き直す --watch は持たない。herdr-app-config/install.sh --watch がこのスクリプトを呼び直す。
# 古い名前の置き場 mods/project-threads/ には触らない（開いている古い一覧の pane のために残し、#38 で外す）
#
# usage: herdr-mod/install.sh
set -euo pipefail

if [[ $# -ne 0 ]]; then
  echo "usage: $0" >&2
  exit 2
fi

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
dst="$home/mods/local-projects"

# 写すファイル（repo からのパス）。main.js・umbrella-view.js が import する中核のファイルを増やしたら、ここに足す
# （core/tests/run.sh のテストが、写した .js の相対の import が置き先にそろうことを確かめる）
FILES=(
  herdr-mod/src/main.js
  herdr-mod/src/umbrella-view.js
  herdr-mod/src/mod.json
  herdr-mod/src/package.json
  core/src/state.js
  core/src/answer.js
  core/src/question-view.js
  core/src/umbrella-model.js
)

[[ -d "$home" ]] || { echo "error: $home がありません。Herdr.app を一度起動してください" >&2; exit 1; }

# 写すものを 1 つのフォルダにそろえてから rsync --delete で置き先に合わせる。置き先にあって写すものに無いファイルを消すため
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
# rsync -a は写す元のフォルダの属性も置き先に写す。mktemp -d の 700 を置き先に持ち込まない
chmod 755 "$staging"
for f in "${FILES[@]}"; do
  cp "$repo/$f" "$staging/"
done

mkdir -p "$home/mods"
# 以前の版の install.sh が張った symlink は実体に置き換える
if [[ -L "$dst" ]]; then rm "$dst"; fi
# Herdr が mod フォルダに書く型定義・エディタ設定は repo に無いので、--delete の対象から外す
rsync -a --delete --exclude '*.d.ts' --exclude 'jsconfig.json' "$staging/" "$dst/"
echo "sync    $dst <- $repo"
