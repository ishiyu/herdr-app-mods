# coordinator・thread・見張りのプログラムを動かす terminal の側（host）との境目。_lib.sh が source する。単体では実行しない。
# bin/ のスクリプトは hc を直接呼ばず、ここの host_* だけを使う。別の host で動かすときは、このファイルと同じ関数を持つ実装に替える。
# TS の側は core/src/lib/host.ts。関数を変えるときは両方を直す
# shellcheck shell=bash
#
# <terminal> は host が付ける番号（hc なら t7）で、project.json の coordinator.terminal と thread.json の terminal に入る。
# 失敗の理由は host のコマンドが stderr に出したものをそのまま通す。

# 起動した thread の terminal に付ける、会話の id の印の名前。host_launch が付け、host_find が探す
HOST_SESSION_LABEL=thread.session

# このスクリプトが動いている terminal の番号を REPLY に入れる。host の terminal の外なら理由を出して失敗する
host_self() {
  REPLY="${HC_TERMINAL_ID:-}"
  if [[ -z "$REPLY" ]]; then
    echo "hc の terminal の中で実行してください（HC_TERMINAL_ID がありません）" >&2
    return 1
  fi
}

# これより後の host_send で、送り手の印（<hc from="...">）を host に付けさせない
host_send_unsigned() {
  unset HC_TERMINAL_ID
}

# terminal の様子を JSON で出す。呼び出し側が読む欄は次だけ:
#   .state           live なら動いている
#   .cwd             起動した作業フォルダ（中のプログラムが移動しても変わらない）
#   .status.state    agent の状態（working / idle / done / blocked / error。分からなければ無い）
#   .foreground.argv 前面のプログラムの引数
# 終了コードは、terminal が無ければ 3、読めなければそのほかの 0 でない値
host_get() { # <terminal>
  hc get "$1" --json
}

# agent の状態（host_get の .status.state）を出す。分からなければ空
host_status() { # <terminal>
  host_get "$1" | jq -r '.status.state // empty'
}

# いま見えている画面の文字を出す
host_screen() { # <terminal>
  hc read "$1" --lines 0
}

# キーを押す。人が打っている途中なら、少し途切れるのを待ってから押す
host_keys() { # <terminal> <キー>
  hc keys "$1" "$2" >/dev/null
}

# 本文を貼り付けて Enter を押す。人の書きかけがあれば、最後の打鍵から DRAFT_WAIT_SEC 秒（_lib.sh）まで待つ。
# 許可の確認などで止まっている（blocked）相手には送らずに失敗する。--wait なら、送ったターンが終わるのを <秒> まで待つ
host_send() { # [--wait <秒>] <terminal> <本文>
  if [[ "$1" == --wait ]]; then
    hc send --wait --timeout "$2" "$3" "$4" >/dev/null
  else
    hc send "$1" "$2" >/dev/null
  fi
}

# agent が作業を終えるか止まるまで、<秒> を上限に待つ
host_wait() { # <terminal> <秒>
  hc wait "$1" --timeout "$2" >/dev/null
}

# thread の agent を、呼び出し元の terminal が終わっても残る terminal で起動し、番号を出す。会話の id の印を付ける。
# 失敗したら host の出力を番号の代わりに出す。失敗を返しても terminal は作られていることがある（host_find で探せる）
host_launch() { # <作業フォルダ> <会話の id> <argv...>
  local cwd="$1" session="$2" out address
  shift 2
  if out="$(hc run --bg --json --outlive-parent --cwd "$cwd" --label "$HOST_SESSION_LABEL=$session" -- "$@")" &&
    address="$(jq -er '.address' <<<"$out")"; then
    printf '%s\n' "$address"
    return 0
  fi
  printf '%s\n' "$out"
  return 1
}

# 裏で動かす補助（見張りなど）を、呼び出し元の terminal と一緒に終わる子として起動する。終わっても呼び出し元に知らせない。
# --rm なら、終わった後に terminal を残さない
host_run_child() { # [--rm] <作業フォルダ> <argv...>
  local options=(--bg)
  if [[ "$1" == --rm ]]; then
    options+=(--rm)
    shift
  fi
  hc run "${options[@]}" --no-notify --json --cwd "$1" -- "${@:2}" >/dev/null
}

# 会話の id の印が付いた、動いている terminal の番号を 1 行ずつ出す
host_find() { # <会話の id>
  local listed
  listed="$(hc ls --json --label "$HOST_SESSION_LABEL=$1")" || return 1
  jq -r '.terminals[].address' <<<"$listed"
}

# 動いている terminal を 1 行ずつ「<番号><タブ><起動した作業フォルダ>」で出す。1 つも無ければ何も出さない。
# host が空の出力を返したときは、「1 つも無い」と読まずに失敗する
host_list() {
  local listed
  listed="$(hc ls --json)" || return 1
  jq -er '[.terminals[] | select(.state != "finished") | [.address, .cwd // ""] | @tsv] | join("\n")' <<<"$listed"
}

# 渡した terminal のうち動いているものの様子を、1 件を {address, state, status, cwd} とする JSON の配列で出す。
# status は agent の状態（host_status と同じ文字列。分からなければ null）。1 つも動いていなければ []。
# 一覧の判定（state.js の rowsOf）が読む terminal の形に合わせてある。agent の状態は host の一覧に無いので、
# 動いている terminal のうち渡したものだけを 1 つずつ読む（読む回数は、渡した中で動いている terminal の数）。
# 一覧に出てから読むまでに無くなった terminal は出さない
host_terminals() { # <terminal>...
  local listed addresses address got out=""
  listed="$(hc ls --json)" || return 1
  addresses="$(jq -r '.terminals[].address | select(IN($ARGS.positional[]))' --args -- "$@" <<<"$listed")" || return 1
  while IFS= read -r address; do
    [[ -n "$address" ]] || continue
    if got="$(host_get "$address")"; then
      out+="$got"$'\n'
    elif [[ $? -ne 3 ]]; then
      return 1
    fi
  done <<<"$addresses"
  jq -cs 'map({address, state, status: (.status.state // null), cwd: (.cwd // null)})' <<<"$out"
}

# host の terminal 全部の様子を、1 件を host_terminals と同じ {address, state, status, cwd} とする JSON の配列で 1 行に出し、
# 変わるたびに次の 1 行を出す。最初の 1 行は起動した時点の全部。終わらずに流し続け、host から受けられなくなったら失敗して終わる。
# 状態の変化は host から流れてくるものを受けるので、何も変わらない間は host に問い合わせない（pj ls --watch が使う）。
# hc の行の形の読み替えは hc-events.ts（lib/host.ts の hcEventsReader）にある。終わった理由は hc が stderr に出したものだけにする
# （呼び出し側は stderr の最後の 1 行を理由として読む）。hc events は終わらずに流し続けるものなので、hc が 0 で終わっても失敗にする
host_events() {
  (set -o pipefail; hc events --json | bun "${BASH_SOURCE[0]%/*}/hc-events.ts") || return
  return 1
}

# terminal の画面をこの terminal に出して操作できるようにする。user が離れるまで戻らない
host_attach() { # <terminal>
  hc attach "$1"
}

# 中のプログラムを終わらせる
host_kill() { # <terminal>
  hc kill "$1"
}

# 終わった terminal を消す
host_remove() { # <terminal>
  hc rm "$1"
}

# 報告の印（_lib.sh の set_current_report・clear_current_report）の写しを、host の画面が読めるように terminal に付ける。
# status と時刻を省くと消す。正本は thread のフォルダのファイルで、報告済みかの判定には写しを使わない。
# 写しを読むのは、thread のフォルダを見ずに terminal だけを並べる画面（herdr-app の sidebar の my-agents の kids.js）と、
# threads/ を読み直すきっかけに時刻の変化を見る一覧（state.js の signatureOf）。読み直した一覧が前の印を読まないよう、
# 印のファイルを変えてから呼ぶ
host_show_report() { # <terminal> [<status> <時刻>]
  hc label "$1" "report=${2:-}" "report.at=${3:-}" >/dev/null
}
