#!/usr/bin/env bash
# rex の、いま focus のある block（これを打った shell の pane）の右に、project の thread の一覧（main.mjs）を開く。
# user が rex の shell の pane で打つ。focus は元の block に残す。
#
# usage: open-in-rex.sh <project のフォルダ> [幅の割合（%、既定 35）]
#
# rex split の COMMAND は login shell の環境で動き、対話の設定（~/.zshrc）は読まないので、この shell の PATH を --env で写す
# （node・回答欄の bin/answer が使う hc・jq を、打った shell と同じものにする）。node も絶対パスで渡す
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! -f "$1/project.json" ]]; then
  echo "usage: $0 <project のフォルダ> [幅の割合（%、既定 35）]" >&2
  exit 1
fi
project="$(cd "$1" && pwd)"
ratio="${2:-35}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
rex="${REX:-$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex}"
node="$(command -v node)" || { echo "node が PATH にありません" >&2; exit 1; }
if [[ ! -d "$here/node_modules" ]]; then
  echo "依存が入っていません。先に pnpm -C $here install を流してください" >&2
  exit 1
fi

exec "$rex" split --split=right --ratio "$ratio" --focus=false --env PATH --label "threads:${project##*/}" -- "$node" "$here/main.mjs" "$project"
