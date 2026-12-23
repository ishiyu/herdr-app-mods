---
description: project の umbrella（作業をまとめる親 issue）の配下の進み具合を GitHub から取り直し、図の pane を新しいタブで開く（project-threads の coordinator 用）
---

user が umbrella の配下の進み具合（完了・着手中・未着手と、未完了の issue の待ち先・積む先の図）を見たいと頼みました。

次の 1 コマンドを実行してください。この command を Skill ツールで呼び直す必要はありません。GitHub は読むだけで、3〜10 秒で終わります。

```
{bin}/overview {project}
```

- 成功したら、出力の 1 行目（完了・着手中・未着手の数）と、タブを開いたか選んだかを伝える。子が多すぎて一部を取れていない issue の行と、`引けない参照:` の行（どの issue のどの参照が、どの番号を引けなかったか）があれば、それも伝える
- umbrella が登録されていなければ、取得の前に止まる。「`/pj-threads:umbrella <owner/repo#番号 か issue の URL>` で登録してから、もう一度 `/pj-threads:overview`」と 1 行で示す（`pj-threads:` を省いた `/overview` は command にならない）
- ほかの失敗は、出力の理由を 1 行で伝える
- 開いたタブは、`{project}/umbrella/` が書き換わると描き直す。図だけを新しくしたいときも、このコマンドを打ち直す（タブは増えない）
