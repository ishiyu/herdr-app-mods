# pj / turn-stopped など、bash のコマンドが source する共通の関数。単体では実行しない。
# shellcheck shell=bash

# shellcheck source=SCRIPTDIR/_host.sh
source "${BASH_SOURCE[0]%/*}/_host.sh"

# thread のフォルダに、claude にも thread にも見せない出来事を 1 件 1 行（時刻・終了コード・理由のタブ区切り）で足す
# （turn-stopped.log・report-unmarked.log）。直近の <残す件数> 件だけを持つ。理由の改行とタブは 1 行に収めるため空白にする。
# TS の写しは core/src/lib/report-mark.ts の appendKeptLine。変えるときは両方を直す
append_kept_line() { # <ファイル> <残す件数> <終了コード> <理由>
  {
    if [[ -f "$1" ]]; then tail -n "$(($2 - 1))" "$1"; fi
    printf '%s\t%s\t%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" "$3" "$(printf '%s' "$4" | tr '\n\t' '  ')"
  } > "$1.tmp.$$" && mv -f "$1.tmp.$$" "$1"
}
