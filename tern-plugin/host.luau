--!strict
-- 一覧のブロック（local-projects.list）。中核が判定まで済ませた `pj ls <project> --json --watch` の一覧を描き、質問への答えは
-- 回答欄の文をそのまま `pj answer <project> <id> --value <文>` に渡す。どの thread をどのタブ・見出しに入れるか、送る 1 行の形は
-- 中核が決める（Luau は中核の state.js・answer.js を使えないので、判定を写すと 2 つがずれる）。hc・Herdr・Tern の CLI と
-- thread のファイル・project.json の中身には触らない（project を探すのに project.json が「あるか」だけを見る）

local ui = tern.ui

-- TUI（tui/src/lib/app.ts の PJ）と同じく PATH に頼らない。tern.plugin.dir は link した元のフォルダ（repo の tern-plugin/）
local PJ = tern.plugin.dir .. "/../core/src/bin/pj"
-- タブの順（中核の core/src/state.js の TABS）
local TABS = { "要対応", "作業中", "待ち", "対応完了" }
-- pj ls --watch が終わったときにつなぎ直すまでの待ち（TUI の RETRY_MS と同じ）
local RETRY_MS = 2000
-- pj answer の待ちの上限（TUI の ANSWER_TIMEOUT_MS と同じ。hc send は coordinator の入力欄に人の書きかけがあると最大 60 秒待つ）
local ANSWER_TIMEOUT_MS = 150000
-- 回答欄のフォーカスを渡すときの node の id（dock の直下の key = "answer"）
local ANSWER_FIELD = "dock.answer"

-- pj ls --json の thread のうち、このブロックが読む項目（core/src/bin/pj-ls.ts の listingOf が出す形）。
-- tern.json.decode は null の項目を落とすので、null になりうる項目は省略できる型にする
type Choice = { key: string, name: string }
type Thread = {
	id: string,
	title: string?,
	tab: string,
	group: string,
	summary: string,
	question: string?,
	questionText: string?,
	choices: { Choice }?,
}
type Listing = { umbrella: string, tabs: { [string]: number }, threads: { Thread } }
-- 回答欄の文と、それがどの thread への答えか。cursor は文字（code point）の位置で持ち、描くときに UTF-16 の位置へ直す
type Draft = { id: string, text: string, cursor: number }
-- 送った結果。回答欄は 1 つなので、送っている間（sending）はどの thread の回答欄も打てなくする
type Send =
	{ kind: "sending", id: string }
	| { kind: "sent", id: string }
	| { kind: "failed", id: string, reason: string }
type State = {
	-- project を探し始めたフォルダ（引数の作業フォルダ、無ければ cx.cwd）
	start: string?,
	project: string?,
	listing: Listing?,
	listError: string?,
	child: Child?,
	retry: TimerHandle?,
	-- unmount の後。再読み込みでは pane が残るので、pane の有無だけでは起こし直しを止められない
	closed: boolean,
	tab: string,
	selected: string?,
	focus: "list" | "answer",
	draft: Draft?,
	send: Send?,
}

-- ブロックがまだあるか。閉じた後の cx:render() は失敗するので、非同期の知らせを受けるたびに見る
local function alive(pane: number): boolean
	for _, p in tern.pane.list() do
		if p.pane == pane then
			return true
		end
	end
	return false
end

-- 非同期の知らせを受けたときに、このブロックの instance がもう描けないか。閉じた後と、再読み込みで別の instance に移った後
-- （pane は残るので alive だけでは分からない）の両方で、cx:render() は失敗する
local function gone(state: State, cx: BlockCx): boolean
	return state.closed or not alive(cx.pane)
end

-- start から親へたどり、project.json のあるフォルダを返す。見つからなければ nil
local function projectOf(start: string): string?
	local dir = string.gsub(start, "(.)/+$", "%1")
	while true do
		if tern.fs.exists(dir .. "/project.json") then
			return dir
		end
		local parent = string.match(dir, "^(.*)/[^/]*$")
		if parent == nil or dir == "/" then
			return nil
		end
		dir = if parent == "" then "/" else parent
	end
end

local function lastLineOf(text: string): string
	local trimmed = string.match(text, "^%s*(.-)%s*$") or ""
	return string.match(trimmed, "([^\n]*)$") or ""
end

local function charsOf(text: string): { string }
	local out = {}
	for _, c in utf8.codes(text) do
		table.insert(out, utf8.char(c))
	end
	return out
end

-- 文字の位置 cursor を、入力欄が数える UTF-16 の位置にする（U+FFFF を超える文字は 2 つに数える）
local function utf16Of(text: string, cursor: number): number
	local units = 0
	local n = 0
	for _, c in utf8.codes(text) do
		if n >= cursor then
			break
		end
		units += if c > 0xFFFF then 2 else 1
		n += 1
	end
	return units
end

-- 空白（ASCII と全角の空白）を飛ばした次の位置（バイト）
local function skipSpace(text: string, at: number): number
	while true do
		local ascii = string.match(text, "^%s+()", at)
		if ascii then
			at = ascii
		elseif string.sub(text, at, at + 2) == "　" then
			at += 3
		else
			return at
		end
	end
end

-- 中核の core/src/answer.js の withChoice の写し（回答欄の先頭を選んだ記号にする。先頭に別の記号「B」「B。」「B: 」などが
-- あれば置き換え、補足は残す）。#165 で user が、この 1 つだけ写すと決めた。写しがずれても下書きの見た目が変わるだけで、
-- coordinator に送る 1 行は中核の answerLine（pj answer --value）が組む。withChoice を変えたら、ここも直す
local function withChoice(value: string, key: string): string
	local first = skipSpace(value, 1)
	local rest = value
	if string.match(string.sub(value, first, first), "^[A-Z]$") then
		local after = first + 1
		local spaced = skipSpace(value, after)
		local stop: number? = nil
		for _, mark in { "。", "、", ".", ":", "：" } do
			if string.sub(value, spaced, spaced + #mark - 1) == mark then
				stop = spaced + #mark
				break
			end
		end
		if stop == nil and (spaced > after or after > #value) then
			stop = spaced
		end
		if stop then
			rest = string.sub(value, skipSpace(value, stop))
		end
	end
	return key .. "。" .. rest
end

local function rowsOf(state: State): { Thread }
	local out = {}
	if state.listing then
		for _, t in state.listing.threads do
			if t.tab == state.tab then
				table.insert(out, t)
			end
		end
	end
	return out
end

-- 選んでいる行と、その位置。選んだ thread がタブに無ければ先頭の行（TUI と同じ）
local function currentOf(rows: { Thread }, selected: string?): (Thread?, number)
	for i, t in rows do
		if t.id == selected then
			return t, i
		end
	end
	return rows[1], 1
end

local function isSending(state: State): boolean
	return state.send ~= nil and state.send.kind == "sending"
end

-- 回答欄に打っているときの、その thread の下書き。一覧にフォーカスがあるときは nil
local function answeringOf(state: State, row: Thread?): Draft?
	local draft = state.draft
	if state.focus == "answer" and row and row.questionText and draft and draft.id == row.id then
		return draft
	end
	return nil
end

local function draftTextOf(state: State, row: Thread): string
	local draft = state.draft
	return if draft and draft.id == row.id then draft.text else ""
end

local function switchTab(state: State, index: number)
	state.tab = TABS[(index - 1) % #TABS + 1]
	state.selected = nil
	state.focus = "list"
end

-- 回答欄にフォーカスを移す。別の thread の下書きがあれば空の回答欄にする（回答欄は 1 つ）
local function enterAnswer(state: State, row: Thread, cx: BlockCx)
	if state.draft == nil or (state.draft :: Draft).id ~= row.id then
		state.draft = { id = row.id, text = "", cursor = 0 }
	end
	state.focus = "answer"
	cx:frame({ { "focus", ANSWER_FIELD } })
end

-- 選択肢の記号を回答欄の先頭に入れ、補足を続けて打てるよう回答欄へ移る（TUI・Herdr の一覧の mod と同じ）
local function choose(state: State, row: Thread, key: string, cx: BlockCx)
	local text = withChoice(draftTextOf(state, row), key)
	state.draft = { id = row.id, text = text, cursor = #charsOf(text) }
	state.focus = "answer"
	cx:frame({ { "focus", ANSWER_FIELD } })
end

local function insert(draft: Draft, text: string)
	local chars = charsOf(draft.text)
	draft.text = table.concat(chars, "", 1, draft.cursor) .. text .. table.concat(chars, "", draft.cursor + 1)
	draft.cursor += #charsOf(text)
end

local function startList(state: State, cx: BlockCx, project: string)
	local lastError: string? = nil
	state.child = tern.process.spawn({ PJ, "ls", project, "--json", "--watch" }, {
		stdout = function(line)
			if gone(state, cx) then
				return
			end
			state.listing = tern.json.decode(line)
			state.listError = nil
			cx:render()
		end,
		stderr = function(line)
			if gone(state, cx) then
				return
			end
			lastError = line
			state.listError = line
			cx:render()
		end,
		exit = function(result)
			state.child = nil
			if gone(state, cx) then
				return
			end
			local why = lastError or `終了コード {result.status}`
			state.listError = `pj ls が終わりました（{why}）。thread の状態が古いままです。{RETRY_MS // 1000} 秒後につなぎ直します`
			cx:render()
			state.retry = tern.timer(RETRY_MS, function()
				state.retry = nil
				if gone(state, cx) then
					return
				end
				startList(state, cx, project)
			end)
		end,
	})
end

local function submit(state: State, row: Thread, draft: Draft, cx: BlockCx)
	local id = row.id
	local value = draft.text
	if string.match(value, "^%s*$") then
		state.send = { kind = "failed", id = id, reason = "回答欄が空です" }
		return
	end
	state.send = { kind = "sending", id = id }
	tern.process.run(
		{ PJ, "answer", state.project :: string, id, "--value", value },
		{ timeout_ms = ANSWER_TIMEOUT_MS },
		function(result)
			if gone(state, cx) then
				return
			end
			if result.status == 0 then
				state.send = { kind = "sent", id = id }
				if state.draft and (state.draft :: Draft).id == id then
					state.draft = { id = id, text = "", cursor = 0 }
				end
			else
				local reason = if result.timed_out
					then "pj answer が時間切れで止められました"
					else lastLineOf(result.stderr)
				if reason == "" then
					reason = `pj answer が終了コード {result.status} で終わりました`
				end
				state.send = { kind = "failed", id = id, reason = reason }
			end
			-- 送っている間は読み取り専用にしたので、打ち直せるよう回答欄にフォーカスを戻す（日本語の変換は、フォーカスのある欄に出る）
			if state.focus == "answer" then
				cx:frame({ { "focus", ANSWER_FIELD } })
			end
			cx:render()
		end
	)
end

-- 回答欄にフォーカスがあるときのキー（TUI は Enter が改行で Ctrl+S が送るだが、Tern のチャットの入力欄に合わせて Enter で送る）
local function answerKey(state: State, row: Thread, draft: Draft, key: Key, cx: BlockCx): boolean
	if key.name == "escape" then
		state.focus = "list"
		cx:frame({ { "focus", tern.json.null } })
		return true
	end
	if isSending(state) then
		return false
	end
	local count = #charsOf(draft.text)
	if key.name == "enter" then
		if key.shift then
			insert(draft, "\n")
		else
			submit(state, row, draft, cx)
		end
	elseif key.name == "backspace" then
		if draft.cursor == 0 then
			return false
		end
		local chars = charsOf(draft.text)
		table.remove(chars, draft.cursor)
		draft.text = table.concat(chars)
		draft.cursor -= 1
	elseif key.name == "left" then
		draft.cursor = math.max(0, draft.cursor - 1)
	elseif key.name == "right" then
		draft.cursor = math.min(count, draft.cursor + 1)
	elseif key.name == "home" or key.name == "end" then
		-- 今の行の頭・末尾（TUI の回答欄と同じ）
		local chars = charsOf(draft.text)
		local at = draft.cursor
		if key.name == "home" then
			while at > 0 and chars[at] ~= "\n" do
				at -= 1
			end
		else
			while at < count and chars[at + 1] ~= "\n" do
				at += 1
			end
		end
		draft.cursor = at
	elseif key.name == "paste" then
		insert(draft, key.text or "")
	elseif key.name ~= "tab" and key.text and key.text ~= "" and not (key.ctrl or key.meta) then
		insert(draft, key.text)
	else
		return false
	end
	return true
end

-- 一覧にフォーカスがあるときのキー（TUI の一覧と同じ所は揃える。thread の画面を開くのは #161）
local function listKey(state: State, rows: { Thread }, row: Thread?, at: number, key: Key, cx: BlockCx): boolean
	if key.ctrl or key.meta or key.alt then
		return false
	end
	local text = key.text or ""
	local index = table.find(TABS, state.tab) or 1
	if key.name == "up" or text == "k" or key.name == "down" or text == "j" then
		if #rows == 0 then
			return false
		end
		local delta = if key.name == "up" or text == "k" then -1 else 1
		state.selected = rows[math.clamp(at + delta, 1, #rows)].id
	elseif key.name == "left" or text == "h" or (key.name == "tab" and key.shift) then
		switchTab(state, index - 1)
	elseif key.name == "right" or text == "l" or key.name == "tab" then
		switchTab(state, index + 1)
	elseif string.match(text, "^[1-4]$") then
		switchTab(state, tonumber(text) :: number)
	elseif key.name == "enter" then
		if row == nil or row.questionText == nil then
			return false
		end
		enterAnswer(state, row, cx)
	elseif row and row.choices and not isSending(state) and string.match(text, "^%a$") then
		-- h・j・k・l は行とタブを動かすので、小文字のそれらは上で取る（大文字なら選択肢になる）
		local upper = string.upper(text)
		for _, choice in row.choices do
			if choice.key == upper then
				choose(state, row, upper, cx)
				return true
			end
		end
		return false
	else
		return false
	end
	return true
end

local function badge(text: string, tone: string, key: string, act: string): Node
	local node = ui.badge(text, tone)
	local p: { [string]: any } = node.p or {}
	p.key = key
	p.actions = { click = act }
	node.p = p
	return node
end

local function keyed(node: Node, key: string): Node
	local p: { [string]: any } = node.p or {}
	p.key = key
	node.p = p
	return node
end

-- 選んだタブの行。並べ替え・絞り込みはせず、pj ls の順のまま並べ、見出し（group）が変わるところに「<見出し> <件数>」を置く
local function rowNodes(rows: { Thread }, current: Thread?): { Node }
	local out: { Node } = {}
	local group: string? = nil
	local list: { Node } = {}
	local n = 0
	local function flush()
		if #list > 0 then
			table.insert(out, ui.node("list", {
				key = `g{n}`,
				selected = if current then `main.g{n}.{current.id}` else nil,
			}, list))
		end
		list = {}
	end
	for _, t in rows do
		if t.group ~= group then
			flush()
			group = t.group
			n += 1
			local count = 0
			for _, other in rows do
				if other.group == group then
					count += 1
				end
			end
			table.insert(out, keyed(ui.text({ ui.span(`{t.group} {count}`, "muted strong") }), `h{n}`))
		end
		-- 行は 2 行に揃え、はみ出す分は切る。「質問」は題名が切られても残るよう題名の前に置く
		local label: { Span } = { ui.span(t.id, "mono muted") }
		if t.questionText then
			table.insert(label, ui.span(" 質問", "error strong"))
		end
		table.insert(label, ui.span(" " .. (t.title or "")))
		local note = if t.questionText then (t.question or "") else t.summary
		table.insert(list, ui.node("item", {
			key = t.id,
			actions = { click = "row=" .. t.id },
		}, {
			ui.lines({
				ui.node("text", { truncate = "end", spans = label }),
				ui.node("text", { truncate = "end", spans = { ui.span(note, if t.questionText then "" else "muted") } }),
			}),
		}))
	end
	flush()
	return out
end

local function sendLineOf(send: Send?): Node?
	if send == nil then
		return nil
	end
	if send.kind == "sending" then
		return ui.text({ ui.span("送信中…", "muted") })
	elseif send.kind == "sent" then
		return ui.text({ ui.span(`{send.id} への答えを coordinator に送りました`, "success") })
	end
	return ui.text({ ui.span(`{send.id} に送れませんでした: {send.reason}`, "error") })
end

local block: BlockDef<State> = {
	font = "sans",
	init = function(cx, args, _saved)
		local start = args[1] or cx.cwd
		local state: State = {
			start = start,
			project = if start then projectOf(start) else nil,
			listing = nil,
			listError = nil,
			child = nil,
			retry = nil,
			closed = false,
			tab = TABS[1],
			selected = nil,
			focus = "list",
			draft = nil,
			send = nil,
		}
		if state.project then
			startList(state, cx, state.project)
		end
		return state
	end,
	unmount = function(state, _cx)
		state.closed = true
		if state.child then
			state.child:kill()
		end
		if state.retry then
			state.retry:cancel()
		end
	end,
	title = function(state)
		local project = state.project
		return if project then "local projects: " .. (string.match(project, "([^/]+)$") or project) else "local projects"
	end,
	view = function(state, _cx)
		if state.project == nil then
			local reason = if state.start
				then `{state.start} から親へたどっても、project.json のあるフォルダ（local projects の project）が見つかりません。project のフォルダの中のシェルから開いてください`
				else "作業フォルダが分からないので、project を探せません。project のフォルダの中のシェルから開いてください"
			return { main = ui.col({ keyed(ui.text({ ui.span(reason, "error") }), "missing") }) }
		end
		local listing = state.listing
		local rows = rowsOf(state)
		local current = currentOf(rows, state.selected)
		local main: { Node } = {}
		if listing and listing.umbrella ~= "" then
			table.insert(main, keyed(ui.text({ ui.span(listing.umbrella, "muted") }), "umbrella"))
		end
		if state.listError then
			table.insert(main, keyed(ui.text({ ui.span(state.listError, "error") }), "error"))
		end
		local sendLine = sendLineOf(state.send)
		if sendLine then
			table.insert(main, keyed(sendLine, "result"))
		end
		local tabs: { Node } = {}
		for i, name in TABS do
			local count = if listing then listing.tabs[name] else 0
			local tone = if name == state.tab then "accent" elseif count > 0 then "neutral" else "muted"
			table.insert(tabs, badge(`{name}({count})`, tone, `tab{i}`, `tab={i}`))
		end
		table.insert(main, keyed(ui.row(tabs), "tabs"))
		if listing == nil then
			table.insert(main, keyed(ui.text({ ui.span("pj ls の最初の一覧を待っています", "muted") }), "empty"))
		elseif #rows == 0 then
			local text = if #listing.threads == 0 then "thread はまだありません" else `{state.tab}の thread はありません`
			table.insert(main, keyed(ui.text({ ui.span(text, "muted") }), "empty"))
		else
			for _, node in rowNodes(rows, current) do
				table.insert(main, node)
			end
		end
		local view: BlockView = {}
		if current and current.questionText then
			-- question.md は thread が書く文なので、shell のコードブロックに Run を出さない
			table.insert(main, keyed(ui.card({ ui.span(`{current.id} の質問`, "strong") }, {
				ui.md(current.questionText, { run = false }),
			}), "question"))
			local sending = isSending(state)
			local buttons: { Node } = {}
			for _, choice in current.choices or {} do
				table.insert(buttons, ui.button(`{choice.key}: {choice.name}`, {
					key = "choice-" .. choice.key,
					size = "sm",
					actions = { click = "choice=" .. choice.key },
					disabled = sending,
				}))
			end
			local draft = state.draft
			local text = draftTextOf(state, current)
			local cursor = if draft and draft.id == current.id then draft.cursor else 0
			local dock: { Node } = {}
			if #buttons > 0 then
				table.insert(dock, keyed(ui.row(buttons), "choices"))
			end
			-- 空でも 3 行の高さで見せる（list.css の .sf-ed-scroll の min-height）。打った行に合わせて 12 行まで伸びる
			table.insert(dock, ui.node("editor", {
				key = "answer",
				text = text,
				cursor = utf16Of(text, cursor),
				readonly = sending,
				variant = "field",
				maxLines = 12,
				placeholder = if state.focus == "answer"
					then "答えを書く（Enter で送る、Shift+Enter で改行、Esc で一覧へ）"
					else "Enter か選択肢の記号で回答欄へ",
			}))
			view.dock = ui.col(dock)
		end
		view.main = ui.col(main)
		return view
	end,
	key = function(state, key, cx)
		if state.listing == nil then
			return false
		end
		local rows = rowsOf(state)
		local row, at = currentOf(rows, state.selected)
		local draft = answeringOf(state, row)
		if row and draft then
			return answerKey(state, row, draft, key, cx)
		end
		return listKey(state, rows, row, at, key, cx)
	end,
	event = function(state, ev, cx)
		local row = currentOf(rowsOf(state), state.selected)
		if ev.ev == "focus" and ev.id == ANSWER_FIELD then
			if row and row.questionText then
				enterAnswer(state, row, cx)
			end
		elseif ev.ev == "action" and ev.act == "tab" then
			switchTab(state, tonumber(ev.value) :: number)
		elseif ev.ev == "action" and ev.act == "row" then
			state.selected = ev.value
			state.focus = "list"
		elseif ev.ev == "action" and ev.act == "choice" then
			if row and row.questionText and not isSending(state) then
				choose(state, row, ev.value, cx)
			end
		end
	end,
}

tern.block.define("list", block)
