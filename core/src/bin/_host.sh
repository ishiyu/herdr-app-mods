# coordinator・thread・見張りのプログラムを動かす terminal の側（host）との境目。_lib.sh が source する。単体では実行しない。
# bin/ の bash のコマンド（answer・pj）は hc を直接呼ばず、ここの host_* だけを使う。別の host で動かすときは、このファイルと同じ関数を
# 持つ実装に替える。ここには bash の使い手が残る関数だけを置く。TS の側は core/src/lib/host.ts で、同じ名前の関数を変えるときは両方を直す
# shellcheck shell=bash
#
# <terminal> は host が付ける番号（hc なら t7）で、project.json の coordinator.terminal と thread.json の terminal に入る。
# 失敗の理由は host のコマンドが stderr に出したものをそのまま通す。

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

# 本文を貼り付けて Enter を押す。人の書きかけがあれば、最後の打鍵から hc の draft_wait の秒数（core/src/lib/claude-terminal.ts の
# DRAFT_WAIT_SEC）まで待つ。
# 許可の確認などで止まっている（blocked）相手には送らずに失敗する。--wait なら、送ったターンが終わるのを <秒> まで待つ
host_send() { # [--wait <秒>] <terminal> <本文>
  if [[ "$1" == --wait ]]; then
    hc send --wait --timeout "$2" "$3" "$4" >/dev/null
  else
    hc send "$1" "$2" >/dev/null
  fi
}

# terminal の画面をこの terminal に出して操作できるようにする。user が離れるまで戻らない
host_attach() { # <terminal>
  hc attach "$1"
}
