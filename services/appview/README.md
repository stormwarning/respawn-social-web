# Appview (HappyView)

The appview is [HappyView](https://happyview.dev) — a lexicon-driven AppView run
as a prebuilt service, not code in this repo. It indexes `social.respawn.*`
records off Jetstream (plus backfill from PDSs) and serves the XRPC read
endpoints the SvelteKit server calls.

This directory holds only what we configure it with:

| File              | Purpose                                                |
| ----------------- | ------------------------------------------------------ |
| `getActivity.lua` | Query script backing `social.respawn.feed.getActivity` |
| `getComments.lua` | Query script backing `social.respawn.feed.getComments` |

Lexicons live in `packages/lexicons/lexicons/`; the ones HappyView needs are
listed below.

## What's indexed

The collections behind the activity feeds and comments:

- `social.respawn.backlog.item` — "added a game to their backlog"
- `social.respawn.graph.follow` — "followed someone"; also what replygate
  follower/following rules check
- `social.respawn.feed.log` — "completed / reviewed / rated a game"
- `social.respawn.feed.like` — "liked someone's log" (likes of lists or
  comments are indexed but left out of the feed)
- `social.respawn.feed.comment` — "commented on someone's log", and the
  comment list on a log page
- `social.respawn.feed.replygate` — not a feed event; read to decide which
  comments are visible

The `incoming` filter means "someone followed you", "someone liked your log",
or "someone commented on your log".

Logs of unreleased games are not filtered here. The web app drops them while
hydrating a page (`apps/web/src/lib/server/feed.ts`), asking the game backend's
`/games/resolve` for a fresh release date, since release dates slip and a date
stored on the log would go stale. Once the game is out the rows reappear in
place, at their `createdAt`.

## Deploy (Railway)

1. Deploy the HappyView template on Railway and attach a Postgres database.
2. Set the service env:

   | Var                    | Value                                               |
   | ---------------------- | --------------------------------------------------- |
   | `DATABASE_URL`         | Railway Postgres connection string                  |
   | `PUBLIC_URL`           | The service's public URL (used for OAuth callbacks) |
   | `SESSION_SECRET`       | `openssl rand -hex 64`                              |
   | `TOKEN_ENCRYPTION_KEY` | `openssl rand -base64 32`                           |
   | `JETSTREAM_URL`        | optional; defaults to Bluesky's jetstream1.us-east  |
   | `RELAY_URL`            | optional; defaults to bsky.network                  |

3. Open the deployed URL and log in with your atproto account. **The first
   account to log in becomes super user**, so do this before sharing the URL.

## Configure

1. **Record lexicons** — Lexicons → Add Lexicon, then upload
   `social.respawn.backlog.item`, `social.respawn.graph.follow`,
   `social.respawn.feed.log`, `social.respawn.feed.like`,
   `social.respawn.feed.comment`, and `social.respawn.feed.replygate`, plus what
   they reference: `social.respawn.defs`, `social.respawn.richtext.facet`, and
   `com.atproto.repo.strongRef`. Adding a record lexicon kicks off a backfill
   job; watch the per-collection counts on the dashboard.
2. **Query lexicons** — upload `social.respawn.feed.getActivity` and
   `social.respawn.feed.getComments`, then attach each script to its lexicon:
   `getActivity.lua` as `xrpc.query:social.respawn.feed.getActivity` and
   `getComments.lua` as `xrpc.query:social.respawn.feed.getComments`. The
   scripts aren't optional: without one, HappyView falls back to its default
   list query, which needs a `target_collection` these lexicons don't have, and
   every request fails with `has no target_collection configured for list queries`.

If you are upgrading an appview that still serves `social.respawn.feed.getTimeline`,
delete that lexicon after `getActivity` is up: nothing calls it any more.

No API key is involved. HappyView's API keys authenticate the **admin API**
only; its XRPC routes reject `Authorization: Bearer hv_…` with a 401 and serve
public records anonymously. The feed takes the actor it is about as a query parameter, so
anonymous is what we want — but note that anyone who can reach the appview can
read any DID's feed, which is why it holds public records only.

## Live indexing not working

Symptom: new records only show up in the feed after a manual backfill. There is
no setting to turn live indexing on. Every record lexicon is already in the
Jetstream `wantedCollections` filter, which the startup
`connecting to jetstream url=…` log line lists. The likely cause is a stalled
Jetstream connection. HappyView 2.16.0 on Railway once went five weeks without
an event, and it logged no disconnect or error the whole time.

1. **Restart the service.** Redeploy it, or change any variable. On startup,
   `jetstream cursor is older than 72 hours, skipping it … age_hours=N` confirms
   the stall: N hours ago is when the last event arrived.
2. **Confirm it's live.** Add a backlog item in the web app. It should appear in
   `getActivity?filter=author` within seconds. To trace individual records, set
   `VERBOSE_EVENT_LOGGING=true` while debugging and unset it after, since it
   logs every record.
3. **Backfill the gap.** Run a backfill for each feed collection from the
   dashboard. Jetstream only replays the last 72 hours, so records written
   during a longer stall aren't redelivered when the connection resumes.

## Point the web app at it

Set in `apps/web/.env` (and in the Netlify site env for production):

```sh
HAPPYVIEW_URL=https://your-happyview.up.railway.app
```

Unset `HAPPYVIEW_URL` falls back to PDS-direct reads, which means no activity
feeds — the activity pages say so rather than erroring.

Smoke test (no auth header, deliberately):

```sh
curl "$HAPPYVIEW_URL/xrpc/social.respawn.feed.getActivity?actor=did:plc:…&filter=all&limit=5"
curl "$HAPPYVIEW_URL/xrpc/social.respawn.feed.getComments?subject=at://did:plc:…/social.respawn.feed.log/…"
```

## Local development

Run HappyView from a clone of its repo with `docker compose up`. SQLite is the
default, so there's no database to set up. Lexicon and script upload are the same
dashboard steps as above.

**Browse the Caddy port, `http://127.0.0.1:3080`.** The dev stack runs three
services and only Caddy is a complete front door: it serves the dashboard and
proxies `/xrpc`, `/admin`, `/auth`, and `/config` to the Rust service. The other
published ports are half the app — `:3001` is the Next dev server with no API
behind it, `:3000` is the API with no dashboard.

Use `127.0.0.1`, not `localhost`, which breaks the OAuth callback. Set
`HAPPYVIEW_URL` in `apps/web/.env` to the same origin you browse.

### If you get `Failed to load config: Config fetch failed: 421`

HappyView resolves every request against a table of known domains (seeded from
`PUBLIC_URL` on first boot, re-synced to it on later boots) and answers `421
Misdirected Request` for any host it doesn't recognise. A 421 means the host in
your address bar isn't the one HappyView knows about.

The usual cause is the Cloudflare tunnel: `scripts/entrypoint.sh` overwrites
`PUBLIC_URL` with the tunnel URL whenever `TUNNEL_URL_FILE` is set, which the
compose file always sets. So the registered domain becomes
`*.trycloudflare.com`, and `127.0.0.1` gets rejected however you reach it.

This bites the SvelteKit server too, not just the browser: `HAPPYVIEW_URL` has
to be a host HappyView knows itself by, so pointing it at `127.0.0.1` while the
tunnel owns the domain row fails with a 421 even though the dashboard loads fine
in your browser.

Two ways out. Quickest is to set `HAPPYVIEW_URL` to the tunnel URL — but the
quick-tunnel hostname is regenerated every time the tunnel restarts, so it goes
stale. Durable is to go local-only: stop the tunnel container, delete the shared
`tunnel-url` file so the entrypoint falls back to your `.env`, set
`PUBLIC_URL=http://127.0.0.1:3080`, and restart. No manual database edit is
needed — HappyView re-points the primary domain row at `PUBLIC_URL` on boot.

Adding `127.0.0.1` as a _second_ domain through the dashboard doesn't work while
the tunnel is up: `POST /admin/domains` rejects a non-https URL unless the
running `PUBLIC_URL` is itself loopback, which it isn't when the tunnel has
replaced it.

### Ports

HappyView's compose publishes `3000` (API), `3001` (dashboard dev server), and
`3080` (Caddy). The IGDB API in `respawn-social-api` defaults to `8000` to stay
clear of them; if you change either, check for a collision first — two services
on one port fail confusingly, with requests silently hitting the wrong one.

### The feed script

`getActivity.lua` runs on both database backends: it branches on `db.backend()`
for placeholder style (`$1` vs `?`) and JSON access (`record::jsonb->>'x'` vs
`json_extract`).

The `::jsonb` cast is not optional on Postgres. HappyView's migration
`20260318000000_uuid_to_text` converted `records.record` from `JSONB` to `TEXT`,
and `->>` has no operator on `text` — without the cast every query dies with
`operator does not exist: text ->> unknown`. SQLite hides this, so a script that
works locally can still fail on a Postgres deployment.

Keep every `db`, `json`, and `toarray` call inside `handle()`. HappyView
validates an uploaded script by executing the chunk in a sandbox where only
`env` is defined, so touching any other injected global at the top level fails
the upload with `attempt to index a nil value (global 'db')` — the script itself
is fine, it just ran too early.

## How the feed query works

`getActivity` takes the DID it is about as `actor` — which is not necessarily the
signed-in viewer, since `/[handle]/activity/following/` asks for someone else's
following feed — plus a `filter` naming the slice:

| `filter`    | Rows                                                                 |
| ----------- | -------------------------------------------------------------------- |
| `author`    | records `actor` wrote                                                |
| `following` | records written by the accounts `actor` follows, minus `actor`'s own |
| `incoming`  | records by others naming `actor` as their subject                    |
| `all`       | the union of the three (default)                                     |

`db.query` can't filter by a set of DIDs, and it orders by index time rather
than the record's own `createdAt` — which would put backfilled history at the
top. So `getActivity.lua` uses `db.raw`:

1. Resolve the filter to a set of author DIDs — `actor` alone, their follows
   (capped at 500), both, or none — and a subject predicate for the filters that
   include incoming activity.
2. One query over all five collections, `WHERE` the author set `OR` the
   subject predicates (follows of `actor`, likes of and comments on `actor`'s
   logs), minus likes and comments of anything but a log and ones on your own
   log. Ordered by the record's
   `createdAt` descending, `uri` breaking ties. A row matching several clauses
   is still one row, so no dedupe is needed.
3. Fetch `limit + 1` rows; if the extra row exists, return a cursor of
   `<createdAt>::<uri>` and resume with a keyset comparison on the next call.
4. Fetch the logs the page's likes and comments point at in one query (one
   whose log is gone drops out), then number every log on the page — its
   1-based position among the author's logs of that game by `createdAt`, the
   same numbering as the `/[handle]/game/[slug]/[n]/` route — and count its
   visible comments.
5. Drop comments the log's replygate hides or disallows (see below). This
   happens after the `LIMIT`, so a page can come back short; the cursor still
   moves on.

`following` short-circuits to an empty feed when the actor follows nobody;
`all` does not, since their own and incoming activity still apply.

Adding a new event type to the feed means adding its collection to the
`collection IN (…)` list, mapping its record fields to a `#feedItem`, and — if
it names a subject — widening the incoming clause, where each subject test is
scoped to its own collection so the JSON comparisons never touch other rows.

## How comment visibility works

Comments live in the commenter's repo, so the log's author can't delete them.
The author's `social.respawn.feed.replygate` record (same rkey as the log)
decides what's shown instead, and both scripts apply it on read:

| Replygate           | Visible comments                                     |
| ------------------- | ---------------------------------------------------- |
| none, or no `allow` | everyone's                                           |
| `allow: []`         | the author's own only                                |
| `allow: [rules…]`   | the author's, plus anyone matching at least one rule |
| `hiddenComments`    | those uris are left out, whatever `allow` says       |

Rules: `followerRule` (commenter follows the author), `followingRule` (author
follows the commenter), `mentionRule` (commenter is a mention facet in the
log's review). They're checked against the graph as indexed now, not when the
comment was written, so unfollowing the author hides a followers-only comment.

`getComments` reads every comment on the log (uri, did, `createdAt` only),
filters, then pages in Lua and fetches full records for just that page, so
`count` and the cursor both reflect what's visible. `includeHidden=true` returns
hidden comments too, flagged `hidden`, for the author's own view.

The visibility code is duplicated between the two scripts because HappyView
scripts can't `require` one another. It's fenced with `KEEP IN SYNC` comments;
change both copies together.

Blocks (`social.respawn.graph.block`) aren't indexed and don't affect comments
yet.
