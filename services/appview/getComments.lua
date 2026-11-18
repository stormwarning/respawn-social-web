-- social.respawn.feed.getComments
--
-- Comments on one log, oldest first, with the log author's replygate applied:
-- comments the author hid are dropped (or flagged, with `includeHidden`), and
-- comments from accounts the replygate doesn't allow are dropped. Attach in
-- HappyView as `xrpc.query:social.respawn.feed.getComments`.
--
-- Only a log with a review can be commented on, so a subject that isn't one —
-- missing, not backfilled yet, or with its review removed — has no comments.
--
-- Rules are evaluated against the graph as it is now, not as it was when the
-- comment was written: unfollowing the author hides a followers-only comment.
--
-- Visibility needs every comment on the log, not just a page of them, so the
-- script reads the whole set's uri/did/createdAt, filters and paginates in Lua,
-- and only then fetches the records on the requested page.
--
-- Every `db` call lives inside handle(): HappyView validates an uploaded script
-- by executing the chunk in a sandbox where only `env` exists.

local LOG = 'social.respawn.feed.log'
local COMMENT = 'social.respawn.feed.comment'
local LOG_PATH = '/' .. LOG .. '/'
local DEFAULT_LIMIT = 50
local MAX_LIMIT = 100

-- SQL varies by backend: `$1,$2,…` vs `?` placeholders, and JSON field access.
-- Same as getActivity.lua; see the notes there.
local function dialect()
	local is_pg = db.backend() == 'postgres'
	local d = {}

	function d.ph(n)
		if is_pg then return '$' .. n end
		return '?'
	end

	function d.json_text(path)
		if not is_pg then return "json_extract(record, '$." .. path .. "')" end
		local keys = {}
		for key in string.gmatch(path, '[^.]+') do
			table.insert(keys, "'" .. key .. "'")
		end
		local last = table.remove(keys)
		local prefix = '(record::jsonb'
		for _, key in ipairs(keys) do
			prefix = prefix .. '->' .. key
		end
		return prefix .. '->>' .. last .. ')'
	end

	d.record_text = is_pg and 'record::text' or 'record'
	d.created_at = d.json_text('createdAt')
	return d
end

local function clamp_limit(raw)
	local n = tonumber(raw) or DEFAULT_LIMIT
	if n < 1 then return DEFAULT_LIMIT end
	if n > MAX_LIMIT then return MAX_LIMIT end
	return math.floor(n)
end

-- Cursor is `<createdAt>::<uri>`; see getActivity.lua.
local function split_cursor(cursor)
	if not cursor or cursor == '' then return nil, nil end
	local at = string.find(cursor, '::', 1, true)
	if not at then return nil, nil end
	return string.sub(cursor, 1, at - 1), string.sub(cursor, at + 2)
end

-- Mirrors `hasReview` in the web app: review text, or a link out to one.
local function has_review(record)
	local review = record.review
	if type(review) ~= 'table' then return false end
	if type(review.text) == 'string' and string.find(review.text, '%S') then return true end
	return type(review.external) == 'table'
end

-- Query params arrive as strings; a test harness may pass a real boolean.
local function truthy(value)
	return value == true or value == 'true' or value == '1'
end

---------------------------------------------------------------------------
-- Comment visibility. KEEP IN SYNC with the copy in getActivity.lua —
-- HappyView scripts can't `require` one another.
---------------------------------------------------------------------------

local VIS_FOLLOW = 'social.respawn.graph.follow'
local VIS_REPLYGATE = 'social.respawn.feed.replygate'
local VIS_MENTION = 'social.respawn.richtext.facet#mention'
local VIS_RULE_FOLLOWER = VIS_REPLYGATE .. '#followerRule'
local VIS_RULE_FOLLOWING = VIS_REPLYGATE .. '#followingRule'
local VIS_RULE_MENTION = VIS_REPLYGATE .. '#mentionRule'

local function vis_rkey(uri)
	return string.match(uri, '([^/]+)$')
end

-- `values` as a placeholder list, appending each to `binds` in order.
local function vis_in_list(d, binds, values)
	local phs = {}
	for _, value in ipairs(values) do
		table.insert(binds, value)
		table.insert(phs, d.ph(#binds))
	end
	return '(' .. table.concat(phs, ', ') .. ')'
end

-- DIDs mentioned in a log's review.
local function vis_mentions(record)
	local dids = {}
	local review = type(record) == 'table' and record.review
	if type(review) ~= 'table' or type(review.facets) ~= 'table' then return dids end
	for _, facet in ipairs(review.facets) do
		if type(facet) == 'table' and type(facet.features) == 'table' then
			for _, feature in ipairs(facet.features) do
				if type(feature) == 'table' and feature['$type'] == VIS_MENTION and feature.did then
					dids[feature.did] = true
				end
			end
		end
	end
	return dids
end

-- Each log's replygate, keyed by log uri. The replygate shares its log's rkey.
-- `allow` is nil when absent (anyone), a possibly-empty list of rule types
-- otherwise; `hidden` is a set of comment uris.
local function vis_replygates(d, logs)
	local gates = {}
	local gate_uris, log_for_gate = {}, {}
	for _, log in ipairs(logs) do
		local gate_uri = 'at://' .. log.did .. '/' .. VIS_REPLYGATE .. '/' .. vis_rkey(log.uri)
		if not log_for_gate[gate_uri] then
			log_for_gate[gate_uri] = log.uri
			table.insert(gate_uris, gate_uri)
		end
	end
	if #gate_uris == 0 then return gates end

	local binds = { VIS_REPLYGATE }
	local sql = 'SELECT uri, '
		.. d.record_text
		.. ' AS record FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND uri IN '
		.. vis_in_list(d, binds, gate_uris)

	for _, row in ipairs(db.raw(sql, binds)) do
		local rec = json.decode(row.record)
		local gate = { hidden = {} }
		if type(rec.allow) == 'table' then
			gate.allow = {}
			for _, rule in ipairs(rec.allow) do
				if type(rule) == 'table' and rule['$type'] then table.insert(gate.allow, rule['$type']) end
			end
		end
		if type(rec.hiddenComments) == 'table' then
			for _, uri in ipairs(rec.hiddenComments) do
				gate.hidden[uri] = true
			end
		end
		gates[log_for_gate[row.uri]] = gate
	end
	return gates
end

-- Follow edges among `dids`, as a set of `<follower> <followed>` keys. DIDs
-- never contain a space.
local function vis_follows(d, dids)
	local edges = {}
	if #dids == 0 then return edges end
	local binds = { VIS_FOLLOW }
	local did_list = vis_in_list(d, binds, dids)
	local subject_list = vis_in_list(d, binds, dids)
	local sql = 'SELECT did, '
		.. d.json_text('subject')
		.. ' AS subject FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND did IN '
		.. did_list
		.. ' AND '
		.. d.json_text('subject')
		.. ' IN '
		.. subject_list
	for _, row in ipairs(db.raw(sql, binds)) do
		if row.subject then edges[row.did .. ' ' .. row.subject] = true end
	end
	return edges
end

-- Visibility of each comment: 'visible', 'hidden' (the author hid it), or nil
-- (the replygate doesn't allow its author). `logs` is a list of
-- `{ uri, did, record }`; `comments` a list of `{ uri, did, subject }`, where
-- `subject` is the commented log's uri. A comment whose log isn't in `logs` is
-- nil too.
local function comment_visibility(d, logs, comments)
	local result = {}
	if #comments == 0 then return result end

	local log_by_uri = {}
	for _, log in ipairs(logs) do
		log_by_uri[log.uri] = log
	end
	local gates = vis_replygates(d, logs)

	-- Only gates with a follow rule need the graph.
	local needs_graph, people, seen = false, {}, {}
	local function add_person(did)
		if not seen[did] then
			seen[did] = true
			table.insert(people, did)
		end
	end
	for _, comment in ipairs(comments) do
		local log = log_by_uri[comment.subject]
		local gate = log and gates[log.uri]
		if gate and gate.allow then
			for _, rule in ipairs(gate.allow) do
				if rule == VIS_RULE_FOLLOWER or rule == VIS_RULE_FOLLOWING then
					needs_graph = true
					add_person(comment.did)
					add_person(log.did)
				end
			end
		end
	end
	local edges = needs_graph and vis_follows(d, people) or {}

	local mentions = {}
	for _, comment in ipairs(comments) do
		local log = log_by_uri[comment.subject]
		if log then
			local gate = gates[log.uri]
			local state = nil
			if gate and gate.hidden[comment.uri] then
				state = 'hidden'
			elseif comment.did == log.did or not gate or not gate.allow then
				-- The author can always comment on their own log.
				state = 'visible'
			else
				for _, rule in ipairs(gate.allow) do
					local allowed = false
					if rule == VIS_RULE_FOLLOWER then
						allowed = edges[comment.did .. ' ' .. log.did] == true
					elseif rule == VIS_RULE_FOLLOWING then
						allowed = edges[log.did .. ' ' .. comment.did] == true
					elseif rule == VIS_RULE_MENTION then
						mentions[log.uri] = mentions[log.uri] or vis_mentions(log.record)
						allowed = mentions[log.uri][comment.did] == true
					end
					if allowed then
						state = 'visible'
						break
					end
				end
			end
			result[comment.uri] = state
		end
	end
	return result
end

---------------------------------------------------------------------------
-- End of comment visibility.
---------------------------------------------------------------------------

local function empty()
	return { comments = toarray({}), count = 0 }
end

function handle()
	local subject = params.subject
	if not subject or subject == '' then
		error('subject is required')
	end
	-- Only logs take comments for now; lists will join here.
	if not string.find(subject, LOG_PATH, 1, true) then return empty() end

	local limit = clamp_limit(params.limit)
	local include_hidden = truthy(params.includeHidden)
	local d = dialect()

	local log_rows = db.raw(
		'SELECT uri, did, '
			.. d.record_text
			.. ' AS record FROM happyview_records WHERE collection = '
			.. d.ph(1)
			.. ' AND uri = '
			.. d.ph(2),
		{ LOG, subject }
	)
	if #log_rows == 0 then return empty() end
	local log = { uri = log_rows[1].uri, did = log_rows[1].did, record = json.decode(log_rows[1].record) }
	if not has_review(log.record) then return empty() end

	-- Every comment on the log, light: visibility and the count need them all.
	local rows = db.raw(
		'SELECT uri, did, '
			.. d.created_at
			.. ' AS ts FROM happyview_records WHERE collection = '
			.. d.ph(1)
			.. ' AND '
			.. d.json_text('subject.uri')
			.. ' = '
			.. d.ph(2),
		{ COMMENT, subject }
	)

	local comments = {}
	for _, row in ipairs(rows) do
		table.insert(comments, { uri = row.uri, did = row.did, subject = subject, ts = row.ts or '' })
	end
	local visibility = comment_visibility(d, { log }, comments)

	-- Sorted here rather than in SQL so ordering and the cursor comparison use
	-- the same (byte-wise) string order on both backends.
	table.sort(comments, function(a, b)
		if a.ts ~= b.ts then return a.ts < b.ts end
		return a.uri < b.uri
	end)

	local count = 0
	local listed = {}
	for _, comment in ipairs(comments) do
		local state = visibility[comment.uri]
		if state == 'visible' then count = count + 1 end
		if state == 'visible' or (state == 'hidden' and include_hidden) then
			comment.hidden = state == 'hidden'
			table.insert(listed, comment)
		end
	end

	-- Keyset pagination, ascending.
	local cursor_ts, cursor_uri = split_cursor(params.cursor)
	local page, next_cursor = {}, nil
	for _, comment in ipairs(listed) do
		local after = not cursor_ts
			or comment.ts > cursor_ts
			or (comment.ts == cursor_ts and comment.uri > cursor_uri)
		if after then
			if #page == limit then
				local last = page[#page]
				next_cursor = last.ts .. '::' .. last.uri
				break
			end
			table.insert(page, comment)
		end
	end

	if #page == 0 then return { comments = toarray({}), count = count } end

	-- Full records for just this page.
	local binds = { COMMENT }
	local uris = {}
	for _, comment in ipairs(page) do
		table.insert(uris, comment.uri)
	end
	local sql = 'SELECT uri, cid, '
		.. d.record_text
		.. ' AS record FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND uri IN '
		.. vis_in_list(d, binds, uris)
	local full = {}
	for _, row in ipairs(db.raw(sql, binds)) do
		full[row.uri] = row
	end

	local out = {}
	for _, comment in ipairs(page) do
		local row = full[comment.uri]
		if row then
			local view = {
				uri = comment.uri,
				cid = row.cid,
				did = comment.did,
				record = json.decode(row.record),
			}
			if comment.hidden then view.hidden = true end
			table.insert(out, view)
		end
	end

	return { comments = toarray(out), cursor = next_cursor, count = count }
end
