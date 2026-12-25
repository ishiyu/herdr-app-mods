# 中核と hc・Herdr アプリの境目

[仕組みの細部の目次](README.md)

## 起動と連絡

Claude Code の mod には依存せず、起動と連絡は `hc` だけで行う。

## local projects と hc の境目

中核（`core/`）は hc・Tern を知らない。`bin/` のコマンドは hc を直接呼ばず、`core/src/lib/host.ts` の `host*` だけを使う（bash の `pj` は `pj attach` の本体を `bin/attach.ts` に渡す）。`core/src/lib/host.ts` は host の約束の型（`HostDriver`）と、使う実装を選んで呼ぶ薄い関数だけを持つ。実装は中核の外の `host/src/<名前>/host.ts` に置き（hc 版は `host/src/herdr/host.ts`、Tern 版は `host/src/tern/host.ts`）、`host/hosts.json` に名前と実装のパス（`host/` からの相対）を並べる（hc 版が先）。別の terminal で動かすときは、`HostDriver` の形の実装を足して登録する。実装が中核を実行時に import するのは `core/src/lib/host-api.ts` だけで、ほかの中核のファイルからは `import type` で型だけを読む。`hc events --json` の行の読み替え（`host/src/herdr/host.ts` の `hostEvents`）は hc 版の実装の一部で、`pj ls --watch` の本体は hc の行の形を知らない。hc 版の実装の単体テストは `host/tests/`（`bun test host/tests`）、型の検査は `pnpm -C host typecheck`。中核の bin のテスト（`core/tests/run.sh`）は、登録の先頭の hc 版を通して偽の hc（`core/tests/stubs/hc`）で流す。Claude Code の画面や会話の記録の読み方と退避のキーは agent の実装の `agent/src/claude/`（`foreground.ts`・`input-box.ts`・`draft.ts`・`transcript.ts`）にあり、host には入れない。

使う実装はプロセスごとに選ぶ。各実装の `detect()` は、このプロセスがその host の terminal の中で動いているかを環境変数だけで答える（hc 版は `HC_TERMINAL_ID`、Tern 版は `TERN_PANE` が空でないか）。

- `pj open`（`bin/open.ts`）は、登録の順に `detect()` を聞いて最初に当たった実装（`detectedHostName()`。どれも当たらなければ登録の先頭）で開き、その名前を project.json の `host` に書く。Tern の pane の中で hc を動かすときは、登録の順で hc 版になる。既にある project の「別の terminal で coordinator が動いていれば断る」確かめは、project.json に記録された host で読む（host が違えば、番号が同じでも別の terminal として確かめる）。記録された host のコマンドを起動できない（その host の外で開いた）ときも、記録された host の名前を出して断る
- project のフォルダを引数で受けるコマンド（`start`・`message`・`handoff`・`cleanup`・`watch`・`thread-keepalive`・`answer`・`overview`・`cloud-notice`・`pr-watch`・`resend-reports`・`attach`・`hide`・`ls`・`status`）は、最初に `useHostOf(<project>)` で project.json の `host` の実装を選ぶ。thread・見張りは coordinator の環境を受け継がない所（クラウド・別の terminal）からも動き、`attach` は host の terminal の外（Tern の一覧のプラグインが開くタブ）からも、`ls` は一覧（TUI・Tern の一覧のプラグインの `pj ls --json --watch`）からも呼ばれ、thread の terminal の番号はその project を開いた host のものなので、環境ではなく記録で決める。`host` の欄の無い project.json は登録の先頭として読み、登録に無い名前・空でない文字列でない値なら理由を出して止まる（ほかの実装に倒さない）
- 自分の terminal から始めるコマンド（`report`・hook の入口の `prompt-submitted`・`turn-stopped`・`relay`・`relay-received`）は、選ばずに `host*` を呼び、そのときの `detectedHostName()` の実装を使う。host の terminal の外で動くコマンド（coordinator の Bash から呼ぶものなど）は、どの `detect()` も当たらないので登録の先頭になる

host の中の場所: `pj open` は、実装の `hostPlace()`（このプロセスの terminal が host の中のどこにあるか。持たない実装・分からなければ null）を project.json の `hostPlace` に記録し、null なら前の記録を消す。`useHostOf` は `hostPlace` が文字列（空文字列も場所の 1 つ）ならそれを実装の `usePlace` に渡し、文字列でない値なら理由を出して止まる。`useHost` は選んだ実装の場所を null に戻す（読み込んだ実装は同じ module が使い回されるので、前の project の場所を持ち越さない）。hc 版は `hostPlace`・`usePlace` を持たず、hc で開いた project の project.json に `hostPlace` は出ない。Tern 版の場所はウィンドウのキー（pane の環境変数 `TERN_WINDOW_KEY`）。

Tern 版はいまは読み取りの操作（`hostSelf`・`hostGet`・`hostStatus`・`hostScreen`・`hostWait`）と、起動・停止の操作（`hostLaunch`・`hostFind`・`hostRunChild`・`hostKill`・`hostKillQuietly`・`hostRemoveCaptured`）と、送信（`hostSend`・`hostKeys`）と、一覧を隣に開く・thread の画面を開く・隠す操作（`hostOpenList`・`hostAttach`・`hostHide`）を持つ。`hostGet` は `tern ls --json`（タブのブロックと、退避中のブロックの `parked`）・`tern agents --json`・`tern process <ブロック> --json` を合わせて hc get の形にそろえ、agents の `working`・`waiting_input`・`idle` を `working`・`blocked`・`idle`、`exited` を終わった terminal に読み替える。0 でない終了コードで終わったブロックは `live` が true のまま残るので、ls の `exited` が null でなければ終わった terminal として読む。`hostStatus` は `tern agents --json` の 1 回で読み（退避中のブロックも出る）、`tern agents` に出ないブロック（シェルの中で起動した Claude Code。`pj open` の coordinator）は、`tern events --filter status_changed` を購読した時点の、そのブロックの行から読む。その行が来たら購読を止め、2 秒たっても来なければ空を返す（無いブロックも空で、終了コード 3 にはしない）。events の行は agent でない素のシェルでも `idle` で出るので、`idle` で送ると決める呼び出し元は先に `isAgentWith` で前面を確かめる。`hostSend` は `tern send <ブロック> text <本文>` で入力欄に入れてから `tern send <ブロック> keys Enter` を押し（`text` の中の改行は入力欄の改行になる）、wait を渡すと `tern agents wait <ブロック> --until idle,waiting_input --timeout <秒>` で待つ。`hostKeys` は `tern send <ブロック> keys <キー>`。`hostLaunch` は thread を呼び出し元の `TERN_PANE`（coordinator の pane）が属するセッションに `tern new tab` で起動し、`tern rename` でタブ名に `thread.session=<会話の id>` の印を付け、`tern park` でタブから外す。park に失敗したら理由を stderr に 1 行出し、タブのまま置いて成功を返す。退避中のブロックのタブ名は ls に出ないので、`hostFind` はタブ名の印と、ブロックの起動のコマンドの文字列（`--session-id <id>`・`--resume <id>`）の両方で探す。`hostKill`・`hostKillQuietly` は `tern close`（Tern は止めたブロックの終了を親に知らせないので、止めるだけ）。`hostRemoveCaptured` は ls に残ったブロック（0 でない終了コードで終わったもの）だけを閉じる。Tern にはブロックどうしの寿命を結ぶ仕組みが無いので、`hostRunChild` はブロックを作らずに裏のプロセス（プロセスのまとまりを分ける）として起こし、補助の出力は捨てる。`hostOpenList` は前の一覧のブロックを `tern close` で閉じ（失敗は捨てる）、`tern split <coordinator> right --cwd <project> -- node <repo>/tui/src/main.ts <project>` で一覧の TUI を coordinator の右に開き、`tern focus <coordinator>` でフォーカスを戻して、開いたブロックの番号を返す（split が失敗・番号が読めない・tern を起動できないときは理由を出して null。フォーカスを戻せないときは理由を出して番号を返す）。`hostAttach` は呼び出し元の pane に画面を出さず、退避中のブロックは `tern unpark <ブロック>`（セッションを省き、退避元＝coordinator のセッションの末尾のタブに戻してウィンドウに表示する）、タブにあるブロックは `tern focus <ブロック>` で表示を切り替えてすぐ戻る。`hostHide` はタブにあるブロックを `tern park` で外し、退避中なら何もせず成功する。どちらも ls に無いブロックは `Tern に <ブロック> のブロックがありません` を出して 3。CLI は `TERN_EXE`、空なら PATH の `tern` を起動する。Tern の CLI は 1 つのウィンドウ（`--window <キー>` のウィンドウ、無ければ `TERN_PANE` を含むウィンドウ、それも無ければ最初のウィンドウ）のセッションだけを見るので、ほかのウィンドウのブロックは「無い」と読む。一覧のプラグインが起こすプロセスは `TERN_PANE` が空なので、`usePlace` で場所（ウィンドウのキー）を受けたら、tern を起こす共通の関数（`tern`・`spawnGroup`。`hostStatus` が events を読む子にも同じ `withPlace` で組んだ引数を渡す）で、すべての呼び出しに `--window <キー>` を付ける（`TERN_PANE` があっても付け、1 つの project の操作をどの呼び出し元からも同じウィンドウに当てる。`--window` はサブコマンドの後ろにしか置けないので、引数に `--` があればその前、無ければ末尾）。利用者に打たせる文字列（`hostStopCommand`・`hostFindCommand`）にも `--window '<キー>'` を付ける。記録したキーのウィンドウが無いと tern は `no window has key …` で失敗するので、その project はそのウィンドウで `pj open` し直す。シェルの中で起動した Claude Code（`pj open` の coordinator）は `tern agents` に出ないので、`hostWait` は待たずに失敗する。Tern 版の単体テストは `host/tests/tern-host.test.ts` で、偽の `tern` を `TERN_EXE` で渡す。

thread と coordinator の中で動く agent（Claude Code）も、host と同じ形で中核の外に置く。中核は agent の約束の型（`AgentDriver`）と、実装を読み込んで呼ぶ薄い関数（`core/src/lib/agent/agent.ts`）、実装が実行時に使ってよい中核の部品の一覧（`core/src/lib/agent-api.ts`）だけを持つ。実装は `agent/src/<名前>/` に置き（Claude Code 版は `agent/src/claude/`。入口は `agent/src/claude/agent.ts`）、`agent/agents.json` に名前と実装のパス（`agent/` からの相対）を並べ、中核は起動時に登録の先頭を読み込む。画面なしで 1 回動かす任意の操作（`cleanup` の要約の `summaryHeadless`・`next-actions` の `nextActionsHeadless`）だけは、project の coordinator の agent（`project.json` の `agent`。無ければ登録の先頭）の実装で呼ぶ（`headlessAgentOf`）。実装が中核を実行時に import するのは `core/src/lib/agent-api.ts` だけで、ほかの中核のファイルからは `import type` で型だけを読む。Claude Code 版の単体テストは `agent/tests/`（`bun test agent/tests`）、型の検査は `pnpm -C agent typecheck`。中核の bin のテストは、登録の先頭の Claude Code 版を通して偽の `claude`（`core/tests/stubs/claude`）と偽の hc で流す。

`bin/` は Herdr アプリ（`herdr-app`）も直接呼ばず、中核の TypeScript には Herdr の知識（`HERDR_` の環境変数・`herdr-mod`）を書かない。一覧の pane を割って開く・前回の一覧の pane を閉じる・進み具合のタブを開くか選ぶ処理は、Herdr の画面の側の処理の置き場 `herdr-mod/src/bin/` のスクリプト（`open-list`・`open-overview`）にある。`bin/open`・`bin/overview` は host の操作（`hostOpenList`・`hostOpenOverview`）を呼び、hc の実装が、Herdr アプリの terminal の中（環境変数 `HERDR_SESSION` がある）でだけそのスクリプトを呼ぶ（Tern の実装の `hostOpenList` は上のとおり）。それ以外では一覧・タブを開かない旨を stderr に出して、coordinator の起動・進み具合の取り直しはそのまま進める。一覧の pane を開けなくても project は開く。開いた pane の番号は `open-list` が stdout で返し、`hostOpenList` がそれを返して、`bin/open` が `project.json` の `listPane` に記録する。一覧を開かなかったとき（Herdr アプリの外・開けなかった）は記録を消す（古い番号が別の pane に使われた後に、その pane を閉じないため）。

thread を片付けで止めるとき（`bin/cleanup`）は `hostKillQuietly` で止める。hc の実装は、その 1 回の `hc kill` の `HC_TERMINAL_ID` を coordinator の terminal にして、親（coordinator）が止めた扱いにし、hc の `exited` の知らせを coordinator に出させない。

利用者向けの文の host の名前と、止める・探すコマンドの案内は、host の実装が返す（`hostName`・`hostStopCommand`・`hostFindCommand`）。

## 書きかけの待ちと許可待ちの断り

相手の agent の入力欄に人の書きかけがあるときの待ちと退避、許可の確認などで止まっている（`blocked`）相手に送らないことは、host によらず中核の送る関数（`core/src/lib/agent/draft-send.ts`。`sendKeepingDraft`・`sendNowKeepingDraft`・`draftBeforeStop` として `core/src/lib/agent/agent.ts` から出す）がする。agent の実装からは入力欄の読み方（`inputBoxStateOf`）と退避のキーの名前（`stashKey`。Claude Code では `ctrl+s`）だけを受ける。

- 送る前に `hostStatus` を読み、`blocked` なら本文もキーも送らずに失敗する。書きかけが変わらなくなるまで待った後にもう一度読む。hc の `send` も `blocked` の相手には送らないが、それに頼らない
- host の約束の `sendWaitsForTyping` は、host の送信・キーが人の打鍵の途切れを待つかの答え（hc 版は待つ、Tern 版は待たない）。待つ host では、書きかけが置かれたままのとき（入力欄が `DRAFT_WAIT_SEC` 秒変わらない）だけ退避してから送り、退避が既にある・入力欄が見えないときは待たずに host の送信の待ちに任せる。待たない host では、そのときも入力欄が `DRAFT_WAIT_SEC` 秒変わらなくなるまで待ってから、退避せずに送る。どちらも `DRAFT_GIVE_UP_SEC` 秒を過ぎたら退避せずに送る
- 一覧の回答欄から送る `sendNowKeepingDraft` は、人が相手の入力欄で打っていないと分かっているので、どの host でも待たない

## 送り手の印

送り手の印（`<hc from="<送り手の terminal>">本文</hc>`）は、どの host でも中核が `core/src/lib/sender-mark.ts` の `signedBy` で包む。host の送信（`hostSend`）は本文を包まない。hc の実装は、`hc send` を呼ぶときだけ子の環境から `HC_TERMINAL_ID` を外す（hc は送り手の `HC_TERMINAL_ID` があると本文を包むため）。`hc run` では外さない（外すと hc が親を記録せず、終了・許可待ちの知らせが coordinator に届かなくなる）。

- 包んで送るのは、thread の報告（`bin/report`・`bin/resend-reports`。thread の terminal）、別の project への回送とその受け取りの知らせ（`bin/relay`・`bin/relay-received`。coordinator の terminal）、coordinator から thread への送信（`bin/message`。coordinator の terminal）。受け手は `from` を記録と照合する
- 見張りと補助の知らせ（`watch`・`pr-watch`・`thread-keepalive`・`cloud-notice`・`handoff`）と、一覧の回答欄の答え（`answer`）は包まない

`bin/message` は、thread に送る本文をいつも `<hc from="<project.json の coordinator の terminal>">本文</hc>` で包む。thread の会話の記録の上では、coordinator の中継も user が thread の画面で直接打った入力も、同じ人の入力（`origin.kind: human`）になる。印があれば、dot-claude の retrospective のように直接の発話だけを数える処理が見分けられる。

- 止まった thread を再開する経路では、本文は claude の引数で渡るので host の送信を通らない。どちらの経路でも `message` が 1 回だけ包む
- 引き継ぎ先の thread の brief は包まない。新しい thread の最初のメッセージで、thread の prompt は最初のメッセージが `<hc from>` で始まると brief が届かなかったとみなすため
- 複数行の本文は、これまでどおり Claude Code が貼り付けとして `<pasted_content>` で包み、その中に `<hc from>` が入る
