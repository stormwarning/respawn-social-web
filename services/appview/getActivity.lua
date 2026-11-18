-- social.respawn.feed.getActivity
--
-- Activity events involving `actor`, newest first. `filter` picks the slice:
-- `author` (records they wrote), `following` (records by the accounts they
-- follow), `incoming` (records by others naming them as subject), or `all`
-- (the union). Attach in HappyView as
-- `xrpc.query:social.respawn.feed.getActivity`.
--
-- Event types: backlog adds, follows, logs, and likes of and comments on logs.
-- `incoming` is "someone followed you", "someone liked your log", or "someone
-- commented on your log". Likes and comments of anything other than a log, on
-- your own log, or on a log without a review (only a review can be liked or
-- commented on; another client may still write one, or the author may remove
-- the review later) are left out. So are comments the log's replygate hides or
-- doesn't allow, which can leave a page short of `limit`.
--
-- Every log on a page carries `commentCount`: its visible comments.
--
-- The feed orders logs by their createdAt like everything else; `datePlayed`
-- is for the profile. Logs of unreleased games are held back by the web app,
-- which asks the game backend for a fresh release date on every read.
--
-- db.query can't filter by a set of DIDs and orders by index time rather than
-- the record's own createdAt, so this goes through db.raw. Placeholders and JSON
-- access differ per backend, hence the db.backend() branches.
--
-- Every `db` call lives inside handle(): HappyView validates an uploaded script
-- by executing the chunk in a sandbox where only `env` exists, so touching `db`
-- at the top level fails the upload with "attempt to index a nil value".

local BACKLOG = 'social.respawn.backlog.item'
local FOLLOW = 'social.respawn.graph.follow'
local LOG = 'social.respawn.feed.log'
local LIKE = 'social.respawn.feed.like'
local COMMENT = 'social.respawn.feed.comment'
-- A liked log's at-uri contains this; a liked list or comment's doesn't.
local LOG_PATH = '/' .. LOG .. '/'
local MAX_FOLLOWS = 500
local DEFAULT_LIMIT = 30
local MAX_LIMIT = 50
-- A feed item quotes this much of a comment; the log page shows the rest.
local SNIPPET_LENGTH = 280
local FILTERS = { all = true, author = true, incoming = true, following = true }

-- SQL varies by backend: `$1,$2,…` vs `?` placeholders, and JSON field access.
local function dialect()
	local is_pg = db.backend() == 'postgres'
	local d = {}

	function d.ph(n)
		if is_pg then return '$' .. n end
		return '?'
	end

	-- `record` is TEXT on Postgres (migration 20260318000000 converted it from
	-- JSONB), so `->>` has no operator without a cast. The cast is a no-op on an
	-- instance old enough to still store JSONB. `path` is dotted for nested
	-- fields, e.g. `subject.uri`.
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

	-- 1-based position of `needle` in `haystack`, 0 when absent.
	function d.position(haystack, needle)
		if is_pg then return 'strpos(' .. haystack .. ', ' .. needle .. ')' end
		return 'instr(' .. haystack .. ', ' .. needle .. ')'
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

-- Cursor is `<createdAt>::<uri>`. ISO timestamps never contain `::`, and an
-- at-uri only ever has single colons, so the first `::` is the separator.
local function split_cursor(cursor)
	if not cursor or cursor == '' then return nil, nil end
	local at = string.find(cursor, '::', 1, true)
	if not at then return nil, nil end
	return string.sub(cursor, 1, at - 1), string.sub(cursor, at + 2)
end

local function follow_subjects(d, actor)
	local sql = 'SELECT '
		.. d.json_text('subject')
		.. ' AS subject FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND did = '
		.. d.ph(2)
		.. ' ORDER BY '
		.. d.created_at
		.. ' DESC LIMIT '
		.. d.ph(3)
	local rows = db.raw(sql, { FOLLOW, actor, MAX_FOLLOWS })

	local dids, seen = {}, {}
	for _, row in ipairs(rows) do
		local subject = row.subject
		-- The actor's own activity belongs to the `author` slice, not this one.
		if subject and subject ~= '' and subject ~= actor and not seen[subject] then
			seen[subject] = true
			table.insert(dids, subject)
		end
	end
	return dids
end

-- Which authors the requested slice covers. `incoming` filters on subject
-- instead, so it contributes nobody here.
local function author_dids(d, filter, actor)
	if filter == 'author' then return { actor } end
	if filter == 'following' then return follow_subjects(d, actor) end
	if filter == 'all' then
		local dids = follow_subjects(d, actor)
		table.insert(dids, actor)
		return dids
	end
	return {}
end

-- A log the feed can show and link to: one with a game slug to address it by.
local function is_log(record)
	return type(record) == 'table' and type(record.game) == 'table' and record.game.slug ~= nil
end

-- Mirrors `hasReview` in the web app: review text, or a link out to one.
local function has_review(record)
	local review = record.review
	if type(review) ~= 'table' then return false end
	if type(review.text) == 'string' and string.find(review.text, '%S') then return true end
	return type(review.external) == 'table'
end

-- Logs by uri, for the likes on a page. A like whose log isn't indexed
-- (deleted, or not backfilled yet), or no longer has a review, gets nothing
-- back and drops out.
local function fetch_logs(d, uris)
	local found = {}
	if #uris == 0 then return found end

	local binds = { LOG }
	local placeholders = {}
	for _, uri in ipairs(uris) do
		table.insert(binds, uri)
		table.insert(placeholders, d.ph(#binds))
	end
	local sql = 'SELECT uri, did, '
		.. d.record_text
		.. ' AS record FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND uri IN ('
		.. table.concat(placeholders, ', ')
		.. ')'

	for _, row in ipairs(db.raw(sql, binds)) do
		local record = json.decode(row.record)
		if is_log(record) and has_review(record) then
			found[row.uri] = { uri = row.uri, did = row.did, record = record }
		end
	end
	return found
end

-- Each log's 1-based position among its author's logs of the same game, oldest
-- first. The web app numbers a log page the same way (`loadLog`), so the number
-- addresses `/<handle>/game/<slug>/<n>/`.
local function number_logs(d, logs)
	local numbers = {}
	if #logs == 0 then return numbers end

	-- Placeholders are appended in statement order: the did list, then slugs.
	local binds = { LOG }
	local did_phs, slug_phs = {}, {}
	local seen_did, seen_slug = {}, {}
	for _, log in ipairs(logs) do
		if not seen_did[log.did] then
			seen_did[log.did] = true
			table.insert(binds, log.did)
			table.insert(did_phs, d.ph(#binds))
		end
	end
	for _, log in ipairs(logs) do
		local slug = log.record.game.slug
		if not seen_slug[slug] then
			seen_slug[slug] = true
			table.insert(binds, slug)
			table.insert(slug_phs, d.ph(#binds))
		end
	end

	local slug_field = d.json_text('game.slug')
	local sql = 'SELECT uri, did, '
		.. slug_field
		.. ' AS slug, '
		.. d.created_at
		.. ' AS ts FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND did IN ('
		.. table.concat(did_phs, ', ')
		.. ') AND '
		.. slug_field
		.. ' IN ('
		.. table.concat(slug_phs, ', ')
		.. ')'

	-- DIDs never contain a space, so it separates the two halves of the key.
	local groups = {}
	for _, row in ipairs(db.raw(sql, binds)) do
		local key = row.did .. ' ' .. row.slug
		groups[key] = groups[key] or {}
		table.insert(groups[key], row)
	end
	for _, group in pairs(groups) do
		table.sort(group, function(a, b)
			local ta, tb = a.ts or '', b.ts or ''
			if ta ~= tb then return ta < tb end
			return a.uri < b.uri
		end)
		for i, row in ipairs(group) do
			numbers[row.uri] = i
		end
	end
	return numbers
end

---------------------------------------------------------------------------
-- Comment visibility. KEEP IN SYNC with the copy in getComments.lua —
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

-- Visible comments per log, keyed by log uri. Logs without a review can't be
-- commented on, so they're skipped and count 0.
local function count_comments(d, logs)
	local counts = {}
	local reviewed, uris = {}, {}
	for _, log in ipairs(logs) do
		if has_review(log.record) then
			table.insert(reviewed, log)
			table.insert(uris, log.uri)
		end
	end
	if #uris == 0 then return counts end

	local binds = { COMMENT }
	local subject_uri = d.json_text('subject.uri')
	local sql = 'SELECT uri, did, '
		.. subject_uri
		.. ' AS subject FROM happyview_records WHERE collection = '
		.. d.ph(1)
		.. ' AND '
		.. subject_uri
		.. ' IN '
		.. vis_in_list(d, binds, uris)

	local comments = {}
	for _, row in ipairs(db.raw(sql, binds)) do
		table.insert(comments, { uri = row.uri, did = row.did, subject = row.subject })
	end
	local visibility = comment_visibility(d, reviewed, comments)
	for _, comment in ipairs(comments) do
		if visibility[comment.uri] == 'visible' then
			counts[comment.subject] = (counts[comment.subject] or 0) + 1
		end
	end
	return counts
end

-- The first SNIPPET_LENGTH characters of a comment, cut on a UTF-8 boundary.
local function snippet(text)
	if type(text) ~= 'string' then return '' end
	if utf8.len(text) == nil or utf8.len(text) <= SNIPPET_LENGTH then return text end
	return string.sub(text, 1, utf8.offset(text, SNIPPET_LENGTH + 1) - 1) .. '…'
end

function handle()
	local actor = params.actor
	if not actor or actor == '' then
		error('actor is required')
	end
	local filter = params.filter
	if not filter or filter == '' then filter = 'all' end
	if not FILTERS[filter] then
		error('unknown filter: ' .. tostring(filter))
	end
	local limit = clamp_limit(params.limit)
	local d = dialect()

	local dids = author_dids(d, filter, actor)
	local want_incoming = filter == 'incoming' or filter == 'all'
	-- `all` still has work to do with zero follows; `following` does not.
	if #dids == 0 and not want_incoming then
		return { feed = toarray({}) }
	end

	-- Binds are positional on SQLite, so every value is appended in the order its
	-- placeholder appears in the finished statement. Each bind() runs in its own
	-- statement because Lua leaves the evaluation order of `..` operands
	-- unspecified.
	local binds = {}
	local function bind(value)
		table.insert(binds, value)
		return d.ph(#binds)
	end

	local collection_phs = {}
	for _, collection in ipairs({ BACKLOG, FOLLOW, LOG, LIKE, COMMENT }) do
		table.insert(collection_phs, bind(collection))
	end

	local clauses = {}
	if #dids > 0 then
		local placeholders = {}
		for _, did in ipairs(dids) do
			table.insert(placeholders, bind(did))
		end
		table.insert(clauses, 'did IN (' .. table.concat(placeholders, ', ') .. ')')
	end

	local subject_uri = d.json_text('subject.uri')
	if want_incoming then
		-- Follows of the actor, and likes of and comments on the actor's logs.
		-- Each is scoped to its collection, so the JSON comparisons never touch
		-- other rows.
		local follow_ph = bind(FOLLOW)
		local subject_ph = bind(actor)
		local follow_author_ph = bind(actor)
		table.insert(
			clauses,
			'(collection = '
				.. follow_ph
				.. ' AND '
				.. d.json_text('subject')
				.. ' = '
				.. subject_ph
				.. ' AND did <> '
				.. follow_author_ph
				.. ')'
		)

		-- A prefix test by substr rather than LIKE, so nothing in a DID can act as
		-- a wildcard. The length is inlined: it is a number computed here, and a
		-- bound one would leave Postgres unable to type `length($n)`.
		local prefix = 'at://' .. actor .. LOG_PATH
		for _, collection in ipairs({ LIKE, COMMENT }) do
			local collection_ph = bind(collection)
			local prefix_ph = bind(prefix)
			local author_ph = bind(actor)
			table.insert(
				clauses,
				'(collection = '
					.. collection_ph
					.. ' AND substr('
					.. subject_uri
					.. ', 1, '
					.. #prefix
					.. ') = '
					.. prefix_ph
					.. ' AND did <> '
					.. author_ph
					.. ')'
			)
		end
	end

	-- A row matching several clauses is still one row, so the OR needs no dedupe.
	local scope_clause = ' AND (' .. table.concat(clauses, ' OR ') .. ')'

	-- Likes of lists or comments, and comments on lists, aren't feed events
	-- yet, and liking or commenting on your own log isn't news.
	-- `'at://' || did || '/'` is the writer's own repo prefix.
	local not_like_ph = bind(LIKE)
	local not_comment_ph = bind(COMMENT)
	local log_path_ph = bind(LOG_PATH)
	local like_clause = ' AND (collection NOT IN ('
		.. not_like_ph
		.. ', '
		.. not_comment_ph
		.. ') OR ('
		.. d.position(subject_uri, log_path_ph)
		.. " > 0 AND substr("
		.. subject_uri
		.. ", 1, length(did) + 6) <> 'at://' || did || '/'))"

	local cursor_clause = ''
	local cursor_ts, cursor_uri = split_cursor(params.cursor)
	if cursor_ts and cursor_uri then
		-- SQLite's `?` is positional, so the timestamp is bound once per use
		-- rather than reusing a single placeholder.
		local ts_lt_ph = bind(cursor_ts)
		local ts_eq_ph = bind(cursor_ts)
		local uri_ph = bind(cursor_uri)
		cursor_clause = ' AND ('
			.. d.created_at
			.. ' < '
			.. ts_lt_ph
			.. ' OR ('
			.. d.created_at
			.. ' = '
			.. ts_eq_ph
			.. ' AND uri < '
			.. uri_ph
			.. '))'
	end

	-- One extra row tells us whether another page exists.
	local limit_ph = bind(limit + 1)

	local sql = 'SELECT uri, did, collection, '
		.. d.record_text
		.. ' AS record, '
		.. d.created_at
		.. ' AS ts FROM happyview_records WHERE collection IN ('
		.. table.concat(collection_phs, ', ')
		.. ')'
		.. scope_clause
		.. like_clause
		.. cursor_clause
		.. ' ORDER BY ts DESC, uri DESC LIMIT '
		.. limit_ph

	local rows = db.raw(sql, binds)

	local page = {}
	local next_cursor = nil
	for i, row in ipairs(rows) do
		if i > limit then
			local last = rows[limit]
			next_cursor = last.ts .. '::' .. last.uri
			break
		end
		table.insert(page, { row = row, rec = json.decode(row.record) })
	end

	-- Likes and comments carry only their log's uri; fetch the logs for the
	-- whole page at once.
	local subject_uris = {}
	for _, entry in ipairs(page) do
		local subject = entry.rec.subject
		local collection = entry.row.collection
		if (collection == LIKE or collection == COMMENT) and type(subject) == 'table' and subject.uri then
			entry.subject_uri = subject.uri
			table.insert(subject_uris, subject.uri)
		end
	end
	local subjects = fetch_logs(d, subject_uris)

	-- Every log the page shows, written, liked, or commented on, needs its
	-- number and comment count. A log liked and commented on in one page is
	-- listed once.
	local logs, listed = {}, {}
	for _, entry in ipairs(page) do
		if entry.row.collection == LOG and is_log(entry.rec) then
			entry.log = { uri = entry.row.uri, did = entry.row.did, record = entry.rec }
		elseif entry.subject_uri then
			entry.log = subjects[entry.subject_uri]
		end
		if entry.log and not listed[entry.log.uri] then
			listed[entry.log.uri] = true
			table.insert(logs, entry.log)
		end
	end
	local numbers = number_logs(d, logs)
	local comment_counts = count_comments(d, logs)

	-- A comment the replygate hides or disallows isn't an event.
	local feed_comments = {}
	for _, entry in ipairs(page) do
		if entry.row.collection == COMMENT and entry.log then
			table.insert(feed_comments, { uri = entry.row.uri, did = entry.row.did, subject = entry.log.uri })
		end
	end
	local visibility = comment_visibility(d, logs, feed_comments)

	local feed = {}
	for _, entry in ipairs(page) do
		local row, rec = entry.row, entry.rec
		local item = {
			uri = row.uri,
			did = row.did,
			createdAt = rec.createdAt or row.ts,
		}
		if row.collection == BACKLOG then
			item.type = 'backlogAdd'
			item.game = rec.game
			item.cover = rec.cover
		elseif row.collection == FOLLOW then
			item.type = 'follow'
			item.subject = rec.subject
		elseif entry.log and (row.collection ~= COMMENT or visibility[row.uri] == 'visible') then
			if row.collection == LOG then
				item.type = 'log'
			elseif row.collection == LIKE then
				item.type = 'logLike'
			else
				item.type = 'logComment'
				item.comment = { uri = row.uri, text = snippet(rec.text) }
			end
			item.game = entry.log.record.game
			item.log = {
				uri = entry.log.uri,
				did = entry.log.did,
				number = numbers[entry.log.uri] or 1,
				commentCount = comment_counts[entry.log.uri] or 0,
				record = entry.log.record,
			}
		end
		-- A like or comment whose log is gone, a hidden comment, or a malformed
		-- log has nothing to show.
		if item.type then table.insert(feed, item) end
	end

	return { feed = toarray(feed), cursor = next_cursor }
end
