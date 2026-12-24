# answer / pj / turn-stopped など、bash のコマンドが source する共通の関数。単体では実行しない。
# shellcheck shell=bash

# shellcheck source=SCRIPTDIR/_host.sh
source "${BASH_SOURCE[0]%/*}/_host.sh"

# terminal の前面で、この prompt ファイルを渡された claude が動いているか。
# host_send は相手がシェルだと本文をコマンドとして実行させてしまうので、送る前に必ず確かめる。
# terminal が無い（再起動で消えた）のは普通に起きる状態なので、「動いていない」に数える
# 終了コードは、動いている 0・動いていない 1（terminal がもう無い not_found を含む）・hc から読めなかった 2。
# 2 を「動いていない」と同じに扱うと、動いている claude の横に同じ会話をもう 1 本起こす（external-data の t083）。
# TS の写しは core/src/lib/claude-terminal.ts の isClaudeWith。変えるときは両方を直す
is_claude_with() { # <terminal> <prompt ファイル>
  local got
  got="$(host_get "$1" 2>/dev/null)" || { if (($? == 3)); then return 1; fi; return 2; }
  claude_with_in "$got" "$2"
}
# host_get の JSON が、前面で <prompt ファイル> を渡された claude が動いている terminal か。is_claude_with が使う。
# state が live、foreground.argv[0] の最後の名前が claude、かつ argv の要素のうち最後の名前が prompt の
# ファイル名と同じもの（改行を含む要素は 1 行ずつ読めないので除く。thread の最初のメッセージが最後の要素に入る）の中に、prompt の
# パスと同じ文字列か、フォルダの実体のパスが prompt のフォルダの実体のパスと同じものがあること。実体で比べるのは、古い置き場
# （.local/hc-projects。新しい置き場への symlink）を通したパスで起動した claude も動いているとみなすため。prompt のファイル自体は
# symlink にしないので、フォルダまでたどる。フォルダが無い・読めない・相対パス（claude の作業フォルダが分からない）なら実体は
# 作れず、その比較は成り立たない。外の realpath は BSD と GNU で振る舞いが違うので使わない。
# TS の写しは core/src/lib/claude-terminal.ts の claudeWithIn。変えるときは両方を直す
claude_with_in() { # <host_get の JSON> <prompt ファイル>
  local prompt="$2" candidates candidate dir real prompt_real="" prompt_tried=""
  candidates="$(jq -r --arg name "${prompt##*/}" '
    select(.state == "live" and ((.foreground.argv[0] // "") | split("/") | last) == "claude")
    | .foreground.argv[] | strings | select((split("/") | last) == $name and (contains("\n") | not))' <<<"$1")" || return 1
  while IFS= read -r candidate; do
    [[ -n "$candidate" ]] || continue
    if [[ "$candidate" == "$prompt" ]]; then return 0; fi
    [[ "$candidate" == /* ]] || continue
    # prompt のフォルダの実体は、比べる候補が出たときに 1 回だけ作る（作れなければ、残りの候補は文字列の一致だけで見る）
    if [[ -z "$prompt_tried" ]]; then
      prompt_tried=1
      dir="${prompt%/*}"
      if [[ "$prompt" == /* ]]; then prompt_real="$(cd -P "${dir:-/}" 2>/dev/null && pwd -P)" || prompt_real=""; fi
    fi
    [[ -n "$prompt_real" ]] || continue
    dir="${candidate%/*}"
    real="$(cd -P "${dir:-/}" 2>/dev/null && pwd -P)" || continue
    if [[ "$real" == "$prompt_real" ]]; then return 0; fi
  done <<<"$candidates"
  return 1
}

# thread のフォルダに、claude にも thread にも見せない出来事を 1 件 1 行（時刻・終了コード・理由のタブ区切り）で足す
# （turn-stopped.log・report-unmarked.log）。直近の <残す件数> 件だけを持つ。理由の改行とタブは 1 行に収めるため空白にする。
# TS の写しは core/src/lib/report-mark.ts の appendKeptLine。変えるときは両方を直す
append_kept_line() { # <ファイル> <残す件数> <終了コード> <理由>
  {
    if [[ -f "$1" ]]; then tail -n "$(($2 - 1))" "$1"; fi
    printf '%s\t%s\t%s\n' "$(date +%Y-%m-%dT%H:%M:%S%z)" "$3" "$(printf '%s' "$4" | tr '\n\t' '  ')"
  } > "$1.tmp.$$" && mv -f "$1.tmp.$$" "$1"
}

# 画面から claude の入力欄を REPLY に入れる。入力欄は、画面の最後の「❯」で始まる行から、その下の罫線（「─」で始まる行）の
# 手前まで。会話の中の user の入力も「❯」で始まるが、入力欄は画面のいちばん下にある。見つからなければ失敗する
input_box_of() { # <画面>
  local line box="" state=none
  while IFS= read -r line; do
    if [[ "$line" == "❯"* ]]; then
      box="$line"
      state=open
    elif [[ "$state" == open ]]; then
      if [[ "$line" == "─"* ]]; then
        state=closed
      else
        box+=$'\n'"$line"
      fi
    fi
  done <<<"$1"
  [[ "$state" == closed ]] || return 1
  REPLY="$box"
}

# 入力欄に書きかけが無いか。claude は「❯」の後ろに NBSP を置く。
# 入力がキューにある間は、空の入力欄に「Press up to edit queued messages」などのヒントが出る（v2.1.322 で 4 通り、
# どれも「Press up to 」で始まる）。書きかけと見なすと、応答中に続けて届く報告がそのたびに core/src/lib/claude-terminal.ts の
# DRAFT_WAIT_SEC 秒遅れる
input_box_is_empty() { # <入力欄>
  local text="${1#❯}"
  text="${text//$'\xc2\xa0'/}"
  [[ -z "${text//[[:space:]]/}" || "$text" == "Press up to "* ]]
}

# 入力欄に退避（claude の Ctrl+S）があるか。claude は入力欄の上の罫線のすぐ上の行の右端に、2.1.325 までは「› stashed」、
# 2.1.326 からは「draft stashed」と出す。会話の中の同じ文字列を拾わないよう、その行だけを見る。
# 2.1.326 からは、退避がある間も空の入力欄に次の入力の候補が出るので、入力欄の中身からは退避の有無が分からない
input_box_stashed() { # <画面>
  local line above="" previous="" marker=""
  while IFS= read -r line; do
    if [[ "$line" == "❯"* && "$previous" == "─"* ]]; then marker="$above"; fi
    above="$previous"
    previous="$line"
  done <<<"$1"
  marker="${marker%"${marker##*[![:space:]]}"}"
  [[ "$marker" == *"draft stashed" || "$marker" == *"› stashed" ]]
}

# 人が相手の入力欄で打っていないと分かっているときに、待たずに書きかけを退避して送る。一覧の回答欄（bin/answer）が使う。
# user は一覧の回答欄で打っているので、core/src/lib/claude-terminal.ts の sendKeepingDraft のように入力欄が DRAFT_WAIT_SEC 秒
# 変わらなくなるのを待つ理由が無い（待つと、ターンの後に入力欄に出る次の入力の候補を書きかけと見て、60 秒遅れる）。入力欄に何か
# 見えれば（書きかけでも候補でも）Ctrl+S を 1 回押す。候補には何も起きず、書きかけは退避されて、送信の後に claude が入力欄へ戻す。
# 押さないとき（sendKeepingDraft と同じ理由）: 退避が既にある・入力欄が画面に見えない・入力欄が空。
# blocked（許可の確認など）なら送らずに 3 を返す（hc send が断る。ダイアログにキーを送らない）。hc が失敗したら 1 を返す。
# 人が最後に相手の入力欄で打ってから hc の draft_wait の秒数（claude-terminal.ts の DRAFT_WAIT_SEC）たっていなければ、退避した後も
# hc send がその秒数まで待つ
send_now_keeping_draft() { # <terminal> <本文>
  local status screen
  status="$(host_status "$1")" || return 1
  [[ "$status" != "blocked" ]] || return 3
  screen="$(host_screen "$1")" || return 1
  if ! input_box_stashed "$screen" && input_box_of "$screen" && ! input_box_is_empty "$REPLY"; then
    host_keys "$1" ctrl+s || return 1
  fi
  host_send "$1" "$2"
}
