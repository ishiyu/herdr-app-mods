--!strict
-- パレットのコマンド。フォーカスしている pane の作業フォルダを引数に、その隣へ一覧のブロック（host.luau）を開く。
-- project を探すのはブロックの側（引数の作業フォルダから親へたどる）

tern.command({
	id = "open",
	title = "local projects の一覧を開く",
	run = function(cx)
		local focused = cx.session:focused()
		local pane = if focused then cx.session:pane(focused) else nil
		local cwd = if pane then pane.cwd or "" else ""
		local opened = cx:new_block("local-projects.list", if cwd ~= "" then { cwd } else {}, "beside")
		if opened == nil then
			cx:toast("error", "local projects の一覧を開けませんでした", "このホストでプラグイン local-projects が読み込まれていません（tern plugin list）")
		end
	end,
})
