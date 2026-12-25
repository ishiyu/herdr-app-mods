---
description: 前回見せた後に終わった thread・あなた待ち・取り込み待ちの PR・動いている thread・前回からの見張りの知らせを 1 回で見せる（local projects の coordinator 用）
---

user が thread 全体の状況をまとめて見たいと頼みました。

次の 1 コマンドを 1 回実行してください。{agent:commandNoReload}手元のファイルと git だけを読み、GitHub には問い合わせません。

```
{bin}/status {project}
```

- 成功したら、出力を省かず・言い換えず・コードブロックにせずに、そのまま応答に貼る
- 貼った後に書き足すのは次の 2 つだけにする
  - 「取り込み待ちの PR」のうち、project memory にある user の許可の範囲のもの
  - user が次にすることの提案（どの質問から答えるか、どれを取り込むか）
- 失敗したら、出力の理由を 1 行で伝える
