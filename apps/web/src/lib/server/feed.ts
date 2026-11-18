import { Collections } from '@respawn-social/lexicons'
import type { FeedCommentSnippet, FeedItem, FeedLogView, FeedPage } from '$lib/server/appview'
import { resolveIds } from '$lib/server/backend'
import type { ResolveResult } from '$lib/types/game'
import { loadGameRecord, type CoverRef } from '$lib/atproto/game'
import type { RespawnLogRecord } from '$lib/atproto/log'
import { resolveHandleForDid, resolvePdsEndpoint } from '$lib/atproto/identity'
import { publicAgent } from '$lib/atproto/public'
import { getRecordOrNull } from '$lib/atproto/records'
import { blobUrl, type RespawnProfileRecord } from '$lib/atproto/profile'
import type { AtprotoDid, Did } from '@atcute/lexicons/syntax'

export interface FeedActor {
	did: string
	handle: string | null
	displayName: string | null
	/** Raw lexicon value, e.g. "she/her"; null when the profile didn't load. */
	pronouns: string | null
	avatarUrl: string | null
}

export interface HydratedFeedItem {
	type: FeedItem['type']
	uri: string
	createdAt: string
	actor: FeedActor
	game: { igdbId: number; slug: string; title: string } | null
	coverUrl: string | null
	subject: FeedActor | null
	/** Set on log (the log itself), logLike (the log liked), and logComment (the log commented on). */
	log: FeedLog | null
	/** Set on logComment. */
	comment: FeedCommentSnippet | null
}

export interface FeedLog {
	/** The log's page. */
	url: string
	author: FeedActor
	record: RespawnLogRecord
	coverUrl: string | null
	commentCount: number
}

export interface HydratedFeed {
	items: HydratedFeedItem[]
	cursor: string | null
}

/**
 * Whether a game is still unreleased, so feed rows about logging it wait.
 *
 * A resolved title with no date is TBA and waits too. An id the backend never
 * mirrored, or a backend too old to send dates, has nothing to wait on.
 */
export function isUnreleased(result: ResolveResult | undefined, now: Date): boolean {
	if (!result || result.titleId === null || result.firstReleaseDate === undefined) return false
	if (result.firstReleaseDate === null) return true
	return new Date(result.firstReleaseDate) > now
}

/**
 * Drop rows about a log (log, logLike, logComment) whose game isn't out yet. Checked fresh on every
 * read, against the backend rather than anything stored on the log, because
 * release dates slip. The rows reappear in place once the game ships.
 */
async function withoutUnreleased(items: FeedItem[], fetchFn?: typeof fetch): Promise<FeedItem[]> {
	const ids = items.flatMap((item) => (item.log && item.game ? [item.game.igdbId] : []))
	if (ids.length === 0) return items

	let resolved: Record<string, ResolveResult>
	try {
		resolved = await resolveIds(ids, fetchFn)
	} catch (err) {
		// A backend outage shouldn't empty the feed; an early log is the lesser harm.
		console.error('[feed] release check failed:', err)
		return items
	}
	const now = new Date()
	return items.filter(
		(item) => !(item.log && item.game && isUnreleased(resolved[item.game.igdbId], now)),
	)
}

/** `/[handle]/game/[slug]/[n]/`, with the first log at the bare game path. */
export function logPath(actor: string, slug: string, n: number): string {
	return `/${actor}/game/${slug}/${n > 1 ? `${n}/` : ''}`
}

/**
 * HappyView returns raw records, so author identity and cover URLs are filled in
 * here. Handles and PDS endpoints come from the memoized resolvers; a lookup
 * that fails leaves the DID showing rather than dropping the row.
 *
 * Rows for unreleased games are dropped, so a page can come back shorter than
 * asked for; the cursor still comes from the appview, so paging carries on.
 */
export async function hydrateFeed(page: FeedPage, fetchFn?: typeof fetch): Promise<HydratedFeed> {
	const feed = await withoutUnreleased(page.feed, fetchFn)

	const dids = new Set<string>()
	for (const item of feed) {
		dids.add(item.did)
		if (item.subject) dids.add(item.subject)
		if (item.log) dids.add(item.log.did)
	}
	const { actorFor, pdsByDid } = await hydrateActors(dids)

	// Logs are written without a cover; it lives on the author's game record.
	const gameCovers = new Map<string, CoverRef | undefined>()
	await Promise.all(
		feed.flatMap((item) => {
			const log = item.log
			const pds = log && pdsByDid.get(log.did)
			if (!log || log.record.cover || !pds) return []
			const key = gameCoverKey(log)
			if (gameCovers.has(key)) return []
			gameCovers.set(key, undefined)
			return loadGameRecord(publicAgent(pds), log.did, log.record.game.igdbId)
				.then((record) => gameCovers.set(key, record?.cover))
				.catch(() => {})
		}),
	)

	return {
		cursor: page.cursor,
		items: feed.map((item) => ({
			type: item.type,
			uri: item.uri,
			createdAt: item.createdAt,
			actor: actorFor(item.did),
			game: item.game ?? null,
			coverUrl: blobUrl(pdsByDid.get(item.did), item.did, item.cover?.image),
			subject: item.subject ? actorFor(item.subject) : null,
			log: item.log
				? hydrateLog(
						item.log,
						actorFor(item.log.did),
						pdsByDid.get(item.log.did),
						gameCovers.get(gameCoverKey(item.log)),
					)
				: null,
			comment: item.type === 'logComment' ? (item.comment ?? null) : null,
		})),
	}
}

export interface HydratedActors {
	/** The actor for a DID, falling back to a bare DID when it wasn't hydrated. */
	actorFor: (did: string) => FeedActor
	pdsByDid: Map<string, string | undefined>
}

/**
 * Handle, profile, and avatar for each DID, plus its PDS. A lookup that fails
 * leaves the DID showing rather than failing the page.
 */
export async function hydrateActors(dids: Iterable<string>): Promise<HydratedActors> {
	const actors = new Map<string, FeedActor>()
	const pdsByDid = new Map<string, string | undefined>()
	await Promise.all(
		[...new Set(dids)].map(async (did) => {
			const [handle, pds] = await Promise.all([
				resolveHandleForDid(did).catch(() => null),
				resolvePdsEndpoint(did as Did | AtprotoDid).catch(() => undefined),
			])
			pdsByDid.set(did, pds)
			let displayName: string | null = null
			let pronouns: string | null = null
			let avatarUrl: string | null = null
			if (pds) {
				const profile = await getRecordOrNull<RespawnProfileRecord>(
					publicAgent(pds),
					did,
					Collections.profile,
					'self',
				).catch(() => null)
				displayName = profile?.value.displayName || null
				pronouns = profile?.value.pronouns || null
				avatarUrl = blobUrl(pds, did, profile?.value.avatar)
			}
			actors.set(did, { did, handle, displayName, pronouns, avatarUrl })
		}),
	)
	return {
		actorFor: (did) =>
			actors.get(did) ?? { did, handle: null, displayName: null, pronouns: null, avatarUrl: null },
		pdsByDid,
	}
}

function gameCoverKey(log: FeedLogView): string {
	return `${log.did}/${log.record.game.igdbId}`
}

function hydrateLog(
	log: FeedLogView,
	author: FeedActor,
	pds: string | undefined,
	gameCover: CoverRef | undefined,
): FeedLog {
	return {
		url: logPath(author.handle ?? author.did, log.record.game.slug, log.number),
		author,
		record: log.record,
		coverUrl: blobUrl(pds, log.did, (log.record.cover ?? gameCover)?.image),
		commentCount: log.commentCount ?? 0,
	}
}
