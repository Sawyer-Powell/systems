-- nvimrpc.lua: one-file Neovim client for Pi Roam's sawyer.nvimrpc plugin.
-- Plain ws:// WebSocket (no TLS in Neovim Lua), JSON messages, nvim-API-only buffer edits,
-- visible agent extmark locks, and visual-selection prompts into a Pi session.

if vim.g.loaded_nvimrpc then
	return
end
vim.g.loaded_nvimrpc = true

local uv = vim.uv or vim.loop
local ns = vim.api.nvim_get_namespaces()["agent"]
if not ns then
	ns = vim.api.nvim_create_namespace("agent")
end
pcall(vim.api.nvim_set_hl, 0, "NvimrpcLock", { link = "Visual" })

local M = {}
_G.Nvimrpc = M

local state_path = vim.fn.stdpath("state") .. "/nvimrpc.json"
local config = { url = nil, token = nil }

local function notify(message)
	vim.notify("nvimrpc: " .. message)
end

local function load_config()
	local ok, data = pcall(vim.fn.readfile, state_path)
	if not ok or not data or #data == 0 then
		return
	end
	local decoded_ok, decoded = pcall(vim.json.decode, table.concat(data, "\n"))
	if decoded_ok and type(decoded) == "table" then
		config.url = decoded.url
		config.token = decoded.token
	end
end

local function save_config()
	pcall(vim.fn.mkdir, vim.fn.stdpath("state"), "p")
	local ok, encoded = pcall(vim.json.encode, config)
	if ok then
		pcall(vim.fn.writefile, { encoded }, state_path)
		pcall(uv.fs_chmod, state_path, 384)
	end
end

local function default_instance()
	local name = vim.g.nvimrpc_name
	if type(name) == "string" and #name > 0 then
		return name
	end
	local host = vim.fn.hostname()
	return host .. ":" .. tostring(vim.fn.getpid())
end

local bit = _G.bit

local function xor_bytes(s, key)
	local out = {}
	local keys = { string.byte(key, 1, 4) }
	for i = 1, #s do
		out[i] = string.char(bit.bxor(string.byte(s, i), keys[(i - 1) % 4 + 1]))
	end
	return table.concat(out)
end

local ws = {
	tcp = nil,
	connected = false,
	handshaking = false,
	hs_buf = "",
	frame_buf = "",
	cont = nil,
	reconnect_timer = nil,
	ping_timer = nil,
	want_closed = false,
	attempt = 0,
	binding = nil,
	next_id = 1,
	pending = {},
}

local locks = {}
local next_lock_id = 1

local function split_lines(text)
	local lines = vim.split(text or "", "\n", { plain = true })
	if #lines > 1 and lines[#lines] == "" then
		table.remove(lines)
	end
	if #lines == 0 then
		lines = { "" }
	end
	return lines
end

local function norm_path(file)
	if not file or file == "" then
		return ""
	end
	local abs = vim.fn.fnamemodify(file, ":p")
	local resolved = vim.fn.resolve(abs)
	if resolved ~= "" then
		return resolved
	end
	return abs
end

local function buffer_list()
	local names = {}
	for _, buf in ipairs(vim.api.nvim_list_bufs()) do
		if vim.api.nvim_buf_is_loaded(buf) then
			local name = vim.api.nvim_buf_get_name(buf)
			if name ~= "" then
				names[#names + 1] = name
			end
		end
	end
	table.sort(names)
	return names
end

local function find_buffer(opts)
	local bufnum = opts and opts.buf
	if bufnum ~= nil then
		if not vim.api.nvim_buf_is_valid(bufnum) then
			error("nvimrpc: invalid buffer " .. tostring(bufnum))
		end
		return bufnum
	end
	local file = opts and opts.file
	if file ~= nil and file ~= "" then
		local target = norm_path(file)
		for _, buf in ipairs(vim.api.nvim_list_bufs()) do
			if vim.api.nvim_buf_is_valid(buf) then
				local name = vim.api.nvim_buf_get_name(buf)
				if name ~= "" and norm_path(name) == target then
					return buf
				end
			end
		end
		local open = buffer_list()
		local listed = #open == 0 and "(none)" or table.concat(open, ", ")
		error("nvimrpc: no open buffer for " .. file .. "; open buffers: " .. listed)
	end
	return vim.api.nvim_get_current_buf()
end

local function buf_file(buf)
	local name = vim.api.nvim_buf_get_name(buf)
	if name == "" then
		return "[No Name]"
	end
	return name
end

local function line_starts(lines)
	local starts = {}
	local pos = 0
	for i, line in ipairs(lines) do
		starts[i] = pos
		pos = pos + #line + 1
	end
	return starts, pos > 1 and pos - 1 or 0
end

local function offset_to_rc(starts, off)
	for i = #starts, 1, -1 do
		if off >= starts[i] then
			return i - 1, off - starts[i]
		end
	end
	return 0, 0
end

local function pos_ge(r1, c1, r2, c2)
	if r1 ~= r2 then
		return r1 > r2
	end
	return c1 >= c2
end

local function pos_le(r1, c1, r2, c2)
	if r1 ~= r2 then
		return r1 < r2
	end
	return c1 <= c2
end

local function lock_positions(lock)
	local ok, mark = pcall(vim.api.nvim_buf_get_extmark_by_id, lock.buf, ns, lock.extmark_id, { details = true })
	if not ok or not mark or #mark < 3 then
		return nil
	end
	local row, col = mark[1], mark[2]
	local details = mark[3]
	local end_row = details.end_row
	local end_col = details.end_col
	if end_row == nil then
		return nil
	end
	return {
		start = { line = row + 1, col = col },
		["end"] = { line = end_row + 1, col = end_col },
		start_row = row,
		start_col = col,
		end_row = end_row,
		end_col = end_col,
	}
end

local function remove_lock(id)
	local lock = locks[id]
	if not lock then
		return false
	end
	locks[id] = nil
	if lock.timer then
		pcall(function()
			lock.timer:stop()
			lock.timer:close()
		end)
	end
	pcall(vim.api.nvim_buf_del_extmark, lock.buf, ns, lock.extmark_id)
	return true
end

local function unlock_locks(lock_id, all)
	local removed = 0
	if all then
		for id in pairs(locks) do
			if remove_lock(id) then
				removed = removed + 1
			end
		end
	elseif lock_id ~= nil and remove_lock(lock_id) then
		removed = 1
	end
	return removed
end

local function clear_all_locks()
	unlock_locks(nil, true)
end

local function lock_create(buf, start_pos, end_pos, label, owner, constraint, ttl)
	local sr = start_pos.line - 1
	local sc = start_pos.col
	local er = end_pos.line - 1
	local ec = end_pos.col
	local start_line = vim.api.nvim_buf_get_lines(buf, sr, sr + 1, false)[1] or ""
	local end_line = vim.api.nvim_buf_get_lines(buf, er, er + 1, false)[1] or ""
	if sc > #start_line then
		sc = #start_line
	end
	if ec > #end_line then
		ec = #end_line
	end
	if er < sr or (er == sr and ec < sc) then
		error("nvimrpc: lock end is before its start")
	end
	local mark = vim.api.nvim_buf_set_extmark(buf, ns, sr, sc, {
		end_row = er,
		end_col = ec,
		hl_group = "NvimrpcLock",
		virt_text = { { " [" .. label .. "] ", "WarningMsg" } },
		virt_text_pos = "eol",
		sign_text = "A",
		sign_hl_group = "DiagnosticWarn",
		right_gravity = false,
		end_right_gravity = true,
	})
	local id = next_lock_id
	next_lock_id = next_lock_id + 1
	local lock = {
		id = id,
		extmark_id = mark,
		buf = buf,
		owner = owner or "",
		label = label or "agent",
		constraint = constraint == true,
	}
	locks[id] = lock
	local seconds = ttl or 600
	local timer = uv.new_timer()
	lock.timer = timer
	timer:start(seconds * 1000, 0, vim.schedule_wrap(function()
		remove_lock(id)
	end))
	return id
end

local function handle_read(params)
	local buf = find_buffer(params)
	local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
	local total = #lines
	local first = params.start or 1
	local last = params["end"] or total
	if first < 1 then
		first = 1
	end
	if last > total then
		last = total
	end
	local out = {}
	if first <= last then
		for i = first, last do
			out[#out + 1] = tostring(i) .. ": " .. (lines[i] or "")
		end
	end
	return { buf = buf, file = buf_file(buf), lines = out, total = total }
end

local function constraint_lock(params, buf)
	if params.constraint == nil then
		return nil
	end
	local lock = locks[params.constraint]
	if not lock or not lock.constraint then
		error("nvimrpc: selection constraint lock is missing or ended")
	end
	return lock.buf == buf and lock or nil
end

local function handle_write(params)
	local buf = find_buffer(params)
	if constraint_lock(params, buf) then
		error("nvimrpc: write is not allowed while a selection prompt constraint is active; use edit within the selection")
	end
	local lines = split_lines(params.content)
	vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
	return { buf = buf, file = buf_file(buf), written = #lines }
end

local function handle_edit(params)
	local buf = find_buffer(params)
	local edits = params.edits or {}
	if #edits == 0 then
		error("nvimrpc: edit needs at least one edit")
	end
	local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
	local text = table.concat(lines, "\n")
	local spans = {}
	for index, edit in ipairs(edits) do
		local old = edit.oldText or ""
		if #old == 0 then
			error("nvimrpc: edit " .. tostring(index) .. " has an empty oldText")
		end
		local matches = {}
		local init = 1
		while true do
			local found = string.find(text, old, init, true)
			if not found then
				break
			end
			matches[#matches + 1] = found
			init = found + 1
		end
		if #matches == 0 then
			error("nvimrpc: oldText not found: " .. old)
		end
		if #matches > 1 then
			error("nvimrpc: oldText is not unique (" .. tostring(#matches) .. " matches): " .. old)
		end
		local s0 = matches[1] - 1
		spans[#spans + 1] = {
			start_off = s0,
			end_off = s0 + #old,
			newText = edit.newText or "",
		}
	end
	table.sort(spans, function(a, b)
		return a.start_off < b.start_off
	end)
	for i = 2, #spans do
		if spans[i].start_off < spans[i - 1].end_off then
			error("nvimrpc: edit replacements overlap")
		end
	end
	local starts = line_starts(lines)
	local lock = constraint_lock(params, buf)
	if lock then
		local range = lock_positions(lock)
		if not range then
			error("nvimrpc: selection constraint lock is missing or ended")
		end
		for _, span in ipairs(spans) do
			local sr, sc = offset_to_rc(starts, span.start_off)
			local er, ec = offset_to_rc(starts, span.end_off)
			if not pos_ge(sr, sc, range.start_row, range.start_col) or not pos_le(er, ec, range.end_row, range.end_col) then
				error(
					"nvimrpc: edit is outside the selection range (lines "
						.. tostring(range.start.line)
						.. "-"
						.. tostring(range["end"].line)
						.. ")"
				)
			end
		end
	end
	-- Apply from the end so earlier offsets stay valid.
	for i = #spans, 1, -1 do
		local span = spans[i]
		local sr, sc = offset_to_rc(starts, span.start_off)
		local er, ec = offset_to_rc(starts, span.end_off)
		local replacement = vim.split(span.newText, "\n", { plain = true })
		vim.api.nvim_buf_set_text(buf, sr, sc, er, ec, replacement)
	end
	return { buf = buf, file = buf_file(buf), replaced = #spans }
end

local function handle_save(params)
	local buf = find_buffer(params)
	local ok, err = pcall(vim.api.nvim_buf_call, buf, function()
		vim.cmd("silent write")
	end)
	if not ok then
		error("nvimrpc: save failed: " .. tostring(err))
	end
	return { buf = buf, file = buf_file(buf), saved = true }
end

local function handle_info()
	local buffers = {}
	local current = vim.api.nvim_get_current_buf()
	for _, buf in ipairs(vim.api.nvim_list_bufs()) do
		if vim.api.nvim_buf_is_loaded(buf) then
			local cursor = { line = 1, col = 0 }
			if buf == current then
				local pos = vim.api.nvim_win_get_cursor(0)
				cursor = { line = pos[1], col = pos[2] }
			else
				local ok, info = pcall(vim.fn.getbufinfo, buf)
				if ok and info and info[1] and info[1].lnum then
					cursor = { line = info[1].lnum, col = 0 }
				end
			end
			buffers[#buffers + 1] = {
				buf = buf,
				file = buf_file(buf),
				modified = vim.bo[buf].modified,
				cursor = cursor,
				mode = buf == current and vim.api.nvim_get_mode().mode or "",
			}
		end
	end
	return { buffers = buffers }
end

local function handle_lock(params)
	local buf = find_buffer(params)
	local id = lock_create(
		buf,
		params.start,
		params["end"],
		params.label or "agent",
		params.owner or "",
		params.constraint,
		params.ttl
	)
	return { lockId = id }
end

local function handle_unlock(params)
	return { removed = unlock_locks(params.lockId, params.all == true) }
end

local function handle_locks()
	local out = {}
	for id, lock in pairs(locks) do
		local range = lock_positions(lock)
		if range then
			out[#out + 1] = {
				id = id,
				owner = lock.owner,
				label = lock.label,
				start = range.start,
				["end"] = range["end"],
				constraint = lock.constraint,
			}
		end
	end
	table.sort(out, function(a, b)
		return a.id < b.id
	end)
	return { locks = out }
end

local handles = {
	read = handle_read,
	write = handle_write,
	edit = handle_edit,
	save = handle_save,
	info = handle_info,
	lock = handle_lock,
	unlock = handle_unlock,
	locks = handle_locks,
}

local function dump(msg)
	return vim.json.encode(msg)
end

local function send_frame(opcode, payload)
	if not ws.tcp or not ws.connected then
		return
	end
	local len = #payload
	local head
	if len < 126 then
		head = string.char(0x80 + opcode, 0x80 + len)
	elseif len < 65536 then
		head = string.char(0x80 + opcode, 0x80 + 126, math.floor(len / 256), len % 256)
	else
		local b = {}
		local n = len
		for i = 8, 1, -1 do
			b[i] = n % 256
			n = math.floor(n / 256)
		end
		head = string.char(0x80 + opcode, 0x80 + 127, unpack(b))
	end
	local seed = uv.hrtime()
	local mask = string.char(
		(seed % 251),
		(math.floor(seed / 251) % 251),
		(math.floor(seed / 63001) % 251),
		(math.floor(seed / 15813251) % 251)
	)
	ws.tcp:write(head .. mask .. xor_bytes(payload, mask))
end

local function send_message(msg)
	send_frame(1, dump(msg))
end

local function fail_pending(reason)
	for _, pending in pairs(ws.pending) do
		if pending.timer then
			pcall(function()
				pending.timer:stop()
				pending.timer:close()
			end)
		end
		if pending.cb then
			local cb = pending.cb
			pending.cb = nil
			pcall(cb, nil, reason)
		end
	end
	ws.pending = {}
end

local function request(method, params, cb)
	if not ws.connected then
		if cb then
			cb(nil, "not connected")
		end
		return
	end
	local id = ws.next_id
	ws.next_id = ws.next_id + 1
	local timer = uv.new_timer()
	local pending = { cb = cb, timer = timer }
	ws.pending[id] = pending
	timer:start(20000, 0, vim.schedule_wrap(function()
		local still = ws.pending[id]
		if still then
			ws.pending[id] = nil
			pcall(function()
				timer:stop()
				timer:close()
			end)
			if still.cb then
				still.cb(nil, "request timed out")
			end
		end
	end))
	send_message({ type = "request", id = id, method = method, params = params or {} })
end

local function handle_reply(msg)
	local id = msg.id
	local pending = ws.pending[id]
	if not pending then
		return
	end
	ws.pending[id] = nil
	if pending.timer then
		pcall(function()
			pending.timer:stop()
			pending.timer:close()
		end)
	end
	if pending.cb then
		if msg.ok then
			pending.cb(msg.result, nil)
		else
			pending.cb(nil, msg.error or "request failed")
		end
	end
end

local function handle_server_request(msg)
	local id = msg.id
	local method = msg.method
	local handler = handles[method]
	if not handler then
		send_message({ type = "reply", id = id, ok = false, error = "nvimrpc: unknown method " .. tostring(method) })
		return
	end
	local ok, result = pcall(handler, msg.params or {})
	if ok then
		send_message({ type = "reply", id = id, ok = true, result = result })
	else
		send_message({ type = "reply", id = id, ok = false, error = tostring(result) })
	end
end

local function handle_message(text)
	local ok, msg = pcall(vim.json.decode, text)
	if not ok or type(msg) ~= "table" then
		return
	end
	if msg.type == "reply" then
		handle_reply(msg)
	elseif msg.type == "request" then
		handle_server_request(msg)
	elseif msg.type == "event" and msg.event == "binding" then
		local previous = ws.binding
		ws.binding = msg.binding
		if previous ~= ws.binding then
			if ws.binding then
				notify("attached to Pi session " .. tostring(ws.binding))
			else
				notify("no Pi session attached")
			end
		end
	end
end

local cleanup_connection
local start_ping
local connect

local function process_frames()
	while true do
		local buf = ws.frame_buf
		local n = #buf
		if n < 2 then
			return
		end
		local b1, b2 = string.byte(buf, 1, 2)
		local fin = bit.band(b1, 0x80) ~= 0
		local opcode = bit.band(b1, 0x0f)
		local masked = b2 >= 128
		local len = masked and (b2 - 128) or b2
		local pos = 3
		if len == 126 then
			if n < 4 then
				return
			end
			len = string.byte(buf, 3) * 256 + string.byte(buf, 4)
			pos = 5
		elseif len == 127 then
			if n < 10 then
				return
			end
			local hi = 0
			for i = 3, 6 do
				hi = hi * 256 + string.byte(buf, i)
			end
			local lo = 0
			for i = 7, 10 do
				lo = lo * 256 + string.byte(buf, i)
			end
			len = hi * 4294967296 + lo
			pos = 11
		end
		local mask = nil
		if masked then
			if n < pos + 3 then
				return
			end
			mask = string.sub(buf, pos, pos + 3)
			pos = pos + 4
		end
		if n < pos + len - 1 then
			return
		end
		local payload = string.sub(buf, pos, pos + len - 1)
		ws.frame_buf = string.sub(buf, pos + len)
		if masked and mask then
			payload = xor_bytes(payload, mask)
		end
		if opcode == 1 or opcode == 2 then
			if fin then
				handle_message(payload)
			else
				ws.cont = (ws.cont or "") .. payload
			end
		elseif opcode == 0 then
			ws.cont = (ws.cont or "") .. payload
			if fin then
				local whole = ws.cont
				ws.cont = nil
				handle_message(whole)
			end
		elseif opcode == 8 then
			if ws.connected then
				send_frame(8, "")
			end
			cleanup_connection("server closed", true)
			return
		elseif opcode == 9 then
			send_frame(10, payload)
		end
	end
end

local function on_data(data)
	if ws.handshaking then
		ws.hs_buf = ws.hs_buf .. data
		local header_end = string.find(ws.hs_buf, "\r\n\r\n", 1, true)
		if not header_end then
			return
		end
		local header = string.sub(ws.hs_buf, 1, header_end + 3)
		local rest = string.sub(ws.hs_buf, header_end + 4)
		ws.hs_buf = ""
		local status = string.match(header, "^HTTP/%d+%.%d+%s+(%d+)")
		if status ~= "101" then
			notify("WebSocket upgrade failed: " .. tostring(status or "no status"))
			ws.want_closed = true
			cleanup_connection("upgrade failed", false)
			return
		end
		ws.handshaking = false
		ws.connected = true
		start_ping()
		send_message({ type = "hello", instance = default_instance(), version = 1 })
		if #rest > 0 then
			ws.frame_buf = ws.frame_buf .. rest
			process_frames()
		end
	else
		ws.frame_buf = ws.frame_buf .. data
		process_frames()
	end
end

local function clear_reconnect()
	if ws.reconnect_timer then
		pcall(function()
			ws.reconnect_timer:stop()
			ws.reconnect_timer:close()
		end)
		ws.reconnect_timer = nil
	end
end

local function stop_ping()
	if ws.ping_timer then
		pcall(function()
			ws.ping_timer:stop()
			ws.ping_timer:close()
		end)
		ws.ping_timer = nil
	end
end

start_ping = function()
	stop_ping()
	ws.ping_timer = uv.new_timer()
	ws.ping_timer:start(30000, 30000, vim.schedule_wrap(function()
		if ws.connected then
			send_frame(9, "")
		end
	end))
end

local function schedule_reconnect()
	if ws.want_closed or ws.reconnect_timer then
		return
	end
	ws.reconnect_timer = uv.new_timer()
	ws.reconnect_timer:start(2000, 0, vim.schedule_wrap(function()
		clear_reconnect()
		if not ws.want_closed and config.url then
			connect()
		end
	end))
end

cleanup_connection = function(reason, reconnect)
	stop_ping()
	local tcp = ws.tcp
	ws.tcp = nil
	ws.connected = false
	ws.handshaking = false
	ws.hs_buf = ""
	ws.frame_buf = ""
	ws.cont = nil
	ws.attempt = ws.attempt + 1
	if tcp then
		pcall(function()
			tcp:read_stop()
			tcp:close()
		end)
	end
	fail_pending(reason)
	clear_all_locks()
	if reconnect then
		schedule_reconnect()
	end
end

local function disconnect(want_closed)
	ws.want_closed = want_closed == true
	clear_reconnect()
	cleanup_connection("disconnected", false)
end

connect = function()
	if ws.connected or ws.handshaking then
		return
	end
	if not config.url or not config.token then
		return
	end
	ws.want_closed = false
	local authority, path_text = string.match(config.url, "^ws://([^/]+)(/.*)$")
	if not authority then
		notify("only plain ws:// URLs are supported")
		return
	end
	local host, port_text = authority:match("^([^:]+):(%d+)$")
	if not host then
		host = authority
		port_text = nil
	end
	local port = tonumber(port_text) or 80
	local path = path_text or "/"
	ws.handshaking = true
	ws.hs_buf = ""
	ws.frame_buf = ""
	ws.cont = nil
	ws.attempt = ws.attempt + 1
	local attempt = ws.attempt
	local host_header = host .. ((port ~= 80) and (":" .. tostring(port)) or "")

	local function current()
		return ws.attempt == attempt and not ws.want_closed
	end

	local function open_tcp(ip)
		if not current() or ws.tcp then
			if ws.attempt == attempt then
				ws.handshaking = false
			end
			return
		end
		local tcp = uv.new_tcp()
		ws.tcp = tcp
		tcp:connect(ip, port, vim.schedule_wrap(function(err)
			if ws.tcp ~= tcp then
				return
			end
			if err then
				notify("connect failed: " .. tostring(err))
				cleanup_connection("connect failed", true)
				return
			end
			tcp:write(table.concat({
				"GET " .. path .. " HTTP/1.1",
				"Host: " .. host_header,
				"Upgrade: websocket",
				"Connection: Upgrade",
				"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
				"Sec-WebSocket-Version: 13",
				"Authorization: Bearer " .. config.token,
				"",
				"",
			}, "\r\n"))
			tcp:read_start(vim.schedule_wrap(function(read_err, data)
				if ws.tcp ~= tcp then
					return
				end
				if read_err or not data or #data == 0 then
					cleanup_connection("connection closed", true)
					return
				end
				on_data(data)
			end))
		end))
	end

	if host:match("^%d+%.%d+%.%d+%.%d+$") then
		open_tcp(host)
	else
		uv.getaddrinfo(host, nil, { socktype = uv.SOCK_STREAM, family = uv.AF_UNSPEC }, vim.schedule_wrap(function(err, addrs)
			if not current() then
				return
			end
			if err or not addrs or #addrs == 0 then
				notify("resolve failed: " .. tostring(err or "no addresses"))
				cleanup_connection("resolve failed", true)
				return
			end
			local ip
			for _, addr in ipairs(addrs) do
				if addr.family == "inet" then
					ip = addr.addr
					break
				end
			end
			open_tcp(ip or addrs[1].addr)
		end))
	end
end

-- Commands -----------------------------------------------------------------

vim.api.nvim_create_user_command("NvimrpcConnect", function(opts)
	local fargs = opts.fargs
	if #fargs < 2 then
		notify("usage: :NvimrpcConnect <ws-url> <token>")
		return
	end
	config.url = fargs[1]
	config.token = fargs[2]
	save_config()
	disconnect(false)
	connect()
	notify("connecting to " .. tostring(config.url))
end, { nargs = "+" })

vim.api.nvim_create_user_command("NvimrpcUnlock", function(opts)
	local arg = opts.fargs[1]
	local lock_id = tonumber(arg)
	if ws.connected then
		request("unlock", { lockId = lock_id, all = arg == nil or arg == "all" }, function(result, err)
			if err then
				notify("unlock failed: " .. tostring(err))
			else
				notify("unlocked " .. tostring(result and result.removed or 0))
			end
		end)
	else
		notify("unlocked " .. tostring(unlock_locks(lock_id, arg == nil or arg == "all")))
	end
end, { nargs = "?" })

vim.api.nvim_create_user_command("NvimrpcDisconnect", function()
	disconnect(true)
	notify("disconnected")
end, {})

vim.api.nvim_create_user_command("NvimrpcStatus", function()
	local status = M.status()
	notify(
		"connected="
			.. tostring(status.connected)
			.. " instance="
			.. tostring(status.instance)
			.. " session="
			.. tostring(status.binding or "none")
	)
end, {})

-- Visual-selection prompt --------------------------------------------------

local function slice_text(lines, start_pos, end_pos)
	local parts = {}
	for row = start_pos.line - 1, end_pos.line - 1 do
		local line = lines[row + 1] or ""
		local a = (row == start_pos.line - 1) and start_pos.col or 0
		local b = (row == end_pos.line - 1) and end_pos.col or #line
		if b > #line then
			b = #line
		end
		parts[#parts + 1] = line:sub(a + 1, b)
	end
	return table.concat(parts, "\n")
end

local function visual_prompt()
	if not ws.connected then
		notify("not connected; run :NvimrpcConnect first")
		return
	end
	local buf = vim.api.nvim_get_current_buf()
	local file = vim.api.nvim_buf_get_name(buf)
	if file == "" then
		notify("buffer has no file")
		return
	end
	local p1 = vim.fn.getpos("v")
	local p2 = vim.fn.getpos(".")
	local mode = vim.fn.visualmode()
	vim.cmd("normal! \27")
	local s_line, s_col = p1[2], p1[3]
	local e_line, e_col = p2[2], p2[3]
	if s_line > e_line or (s_line == e_line and s_col > e_col) then
		s_line, e_line = e_line, s_line
		s_col, e_col = e_col, s_col
	end
	local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
	local start_pos = { line = s_line, col = s_col - 1 }
	local end_pos
	if mode == "V" then
		start_pos.col = 0
		end_pos = { line = e_line, col = #(lines[e_line] or "") }
	else
		end_pos = { line = e_line, col = e_col }
	end
	local selected = slice_text(lines, start_pos, end_pos)
	local prompt = vim.fn.input("Prompt: ")
	if not prompt or prompt == "" then
		return
	end
	request("prompt", {
		file = file,
		start = start_pos,
		["end"] = end_pos,
		text = selected,
		prompt = prompt,
	}, function(result, err)
		if err then
			notify("prompt failed: " .. tostring(err))
		else
			notify("prompt sent; lock " .. tostring(result and result.lockId or "?"))
		end
	end)
end

vim.keymap.set("x", "<leader>ai", visual_prompt, { desc = "Prompt Pi agent about selection" })

-- Startup ------------------------------------------------------------------

load_config()
if config.url and config.token then
	vim.schedule(function()
		connect()
	end)
end

M.connect = connect
M.disconnect = disconnect
M.request = request
M.call = function(method, params)
	local handler = handles[method]
	if not handler then
		error("nvimrpc: unknown method " .. tostring(method))
	end
	return handler(params or {})
end
M.locks = function()
	return handle_locks()
end
M.status = function()
	return {
		connected = ws.connected,
		url = config.url,
		binding = ws.binding,
		instance = default_instance(),
	}
end
