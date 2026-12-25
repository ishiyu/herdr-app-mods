#!/usr/bin/env bash
# tern plugin test のシナリオが一覧を描く、使い捨ての project を作る。形は tui/tests/listing-contract.test.ts の makeProject と同じ
# （project.json・threads/<id>/thread.json・status.json・report-current・question.md）。
# thread は terminal を持たない（thread.json の terminal が null）。プラグインが起こす pj ls は本物の hc に問い合わせるので、
# user の terminal の番地と重ならないようにする。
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
