# coordinator・thread・見張りのプログラムを動かす terminal の側（host）との境目。_lib.sh が source する。単体では実行しない。
# bin/ の bash のコマンド（pj）は hc を直接呼ばず、ここの host_* だけを使う。別の host で動かすときは、このファイルと同じ関数を
# 持つ実装に替える。ここには bash の使い手が残る関数だけを置く。TS の側は core/src/lib/host.ts で、同じ名前の関数を変えるときは両方を直す
# shellcheck shell=bash
#
# <terminal> は host が付ける番号（hc なら t7）で、project.json の coordinator.terminal と thread.json の terminal に入る。
# 失敗の理由は host のコマンドが stderr に出したものをそのまま通す。

# terminal の様子を JSON で出す。呼び出し側が読む欄は次だけ:
#   .state           live なら動いている
#   .cwd             起動した作業フォルダ（中のプログラムが移動しても変わらない）
#   .status.state    agent の状態（working / idle / done / blocked / error。分からなければ無い）
#   .foreground.argv 前面のプログラムの引数
# 終了コードは、terminal が無ければ 3、読めなければそのほかの 0 でない値
host_get() { # <terminal>
  hc get "$1" --json
}

# terminal の画面をこの terminal に出して操作できるようにする。user が離れるまで戻らない
host_attach() { # <terminal>
  hc attach "$1"
}
