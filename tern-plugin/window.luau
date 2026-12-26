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

-- 一覧のブロック（host.luau）が行の操作で cx:open に渡す tern-local-projects:attach?project=<符号化した project のフォルダ>&id=<id> を受け、
-- 新しいタブで `pj attach <project> <id>` を走らせる。ブロックはタブを開けず、ブロックが起こしたプロセスには tty が無いので、
-- hc で動く thread の画面（hc attach）を出せない。Tern で動く thread なら、そのタブの pj attach が退避中の thread のタブを出して終わる。
-- タブは pj attach が 0 で終われば閉じ、失敗なら理由を残す。pj は host.luau と同じく tern.plugin.dir から指す
local PJ = tern.plugin.dir .. "/../core/src/bin/pj"

local function percentDecoded(text: string): string
	return (string.gsub(text, "%%(%x%x)", function(hex)
		return string.char(tonumber(hex, 16) :: number)
	end))
end

-- シェルに渡す 1 語。単一引用符で囲み、中の単一引用符は閉じてから \' で入れる
local function shellWord(text: string): string
	return "'" .. (string.gsub(text, "'", "'\\''")) .. "'"
end

tern.route.link(function(link, cx)
	local query = string.match(link.url, "^tern%-local%-projects:attach%?(.*)$")
	if query == nil then
		return nil
	end
	local project = string.match(query, "^project=([^&]*)&")
	local id = string.match(query, "&id=([^&]*)$")
	-- pj attach が受ける形（t<数字>）でない id と、project の無い URL は、何も開かずに受けたことにする（ほかの route に回さない）
	if project == nil or id == nil or string.match(id, "^t%d+$") == nil then
		return { handled = true }
	end
	local dir = percentDecoded(project)
	cx.layout:new_tab({ cwd = dir, command = `{shellWord(PJ)} attach {shellWord(dir)} {shellWord(id)}` })
	return { handled = true }
end)
