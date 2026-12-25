#!/usr/bin/env bash
# tern plugin test のシナリオが一覧を描く、使い捨ての project を作る。形は tui/tests/listing-contract.test.ts の makeProject と同じ
# （project.json・threads/<id>/thread.json・status.json・report-current・question.md）。
# t004 のほかの thread は terminal を持たない（thread.json の terminal が null）。プラグインが起こす pj ls は本物の hc に
# 問い合わせるので、user の terminal の番地と重ならないようにする。
# 質問を準備中の行（t004）は terminal が動いていないと作れないので、user の hc の動いている terminal を 1 つ読んで
# thread.json に書く（読むだけで、terminal を作らない・触らない）。
#
# usage: make-fixture.sh <作るフォルダ>   （既にあれば消して作り直す）
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: make-fixture.sh <作るフォルダ>" >&2
  exit 1
fi
project=$1
rm -rf "$project"
mkdir -p "$project/threads"
printf '%s\n' '{"name":"demo","coordinator":{"terminal":null},"umbrella":"ishiyu/demo#5","umbrellaTitle":"通知を届ける"}' > "$project/project.json"

# <id> <題名> <status.json の中身（空なら書かない）>
thread() {
  local dir="$project/threads/$1"
  mkdir -p "$dir"
  printf '{"id":"%s","title":"%s","model":"opus","terminal":null,"startedAt":"2026-12-05T00:00:00Z"}\n' "$1" "$2" > "$dir/thread.json"
  if [[ -n $3 ]]; then
    printf '%s\n' "$3" > "$dir/status.json"
    printf 'done 2026-12-05T00:30:00Z\n' > "$dir/report-current"
  fi
}

thread t001 "報告済みの thread" '{"status":"done","summary":"終わりました","at":"2026-12-05T00:30:00Z","contextTokens":52300}'
# t002 の報告は流す時点の 3 時間 30 分前にし、list.txt が行の右端の経過時間を「3h」と確かめる（固定の日付だと日が進むと変わる。
# 時刻を手元の時刻（JST）として読む誤りがあると 3h にならない）。date の -v は macOS、-d は GNU
recent=$(date -u -v-210M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '210 minutes ago' +%Y-%m-%dT%H:%M:%SZ)
thread t002 "質問のある thread" "{\"status\":\"needs-you\",\"summary\":\"聞きたい\",\"at\":\"$recent\",\"contextTokens\":1200}"
printf 'needs-you %s\n' "$recent" > "$project/threads/t002/report-current"
cat > "$project/threads/t002/question.md" <<'EOF'
# t002 の質問: どちらにするか

一覧をどこに置くかを決めたい。

## 選択肢

### A: 右に置く

### B: 浮かべる

## 推奨

B。理由。
EOF
thread t003 "止まった thread" ''

# headless の Tern はシナリオのシェルの HOME・XDG_STATE_HOME を使い捨てのフォルダに替えていて、そのままでは hc が user の
# session に届かない（socket のパスが長すぎると断られる）ので、本当の home で問い合わせる。
# 許可待ち・エラーの terminal は見出しが許可待ち・エラーになり、準備中にならないので選ばない
home=$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory | awk '{print $2}')
terminal=$(env -u XDG_STATE_HOME HOME="$home" hc ls --json |
  jq -r '[.terminals[] | select(.state == "live" and (.status // "") != "blocked" and (.status // "") != "error")][0].address // empty')
if [[ -z $terminal ]]; then
  echo "質問を準備中の行に使う、動いている hc の terminal がありません" >&2
  exit 1
fi
dir="$project/threads/t004"
mkdir -p "$dir"
printf '{"id":"t004","title":"質問を準備中の thread","model":"opus","terminal":"%s","startedAt":"2026-12-05T00:00:00Z"}\n' "$terminal" > "$dir/thread.json"
printf '%s\n' '{"status":"needs-you","summary":"聞きたいことがある","at":"2026-12-05T00:50:00Z"}' > "$dir/status.json"
printf 'needs-you 2026-12-05T00:50:00Z\n' > "$dir/report-current"
