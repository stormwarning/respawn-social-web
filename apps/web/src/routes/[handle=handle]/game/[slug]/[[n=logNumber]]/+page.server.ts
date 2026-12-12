import { AtUri, type Agent } from '@atproto/api'
import { error, fail, redirect } from '@sveltejs/kit'
import { Collections } from '@respawn-social/lexicons'
import type { Actions, PageServerLoad } from './$types'
import {
	createComment,
	deleteComment,
	HiddenCommentLimitError,
	mayComment,
	replyRefusal,
	RESPAWN_COMMENT_COLLECTION,
	setCommentHidden,
	updateComment,
	type RespawnCommentRecord,
} from '$lib/atproto/comment'
import { findFollow } from '$lib/atproto/graph'
import { createLike, deleteLike, findLike } from '$lib/atproto/like'
import { getRecordOrNull, toPlainRecord } from '$lib/atproto/records'
import { hasReview, listLogs, type RespawnReplygateRecord } from '$lib/atproto/log'
import { avatarUrlForBlob, blobUrl, type RespawnProfileRecord } from '$lib/atproto/profile'
import { loadGameRecord } from '$lib/atproto/game'
import { getBlobUrl, resolveLogMedia, visiblePhotos } from '$lib/atproto/grain'
import { publicAgent, resolveActor } from '$lib/atproto/public'
import { hydrateComment, loadComments } from '$lib/server/comments'
import { hydrateActors } from '$lib/server/feed'
import { cachePageData } from '$lib/server/page-cache'

const MAX_COMMENT_LENGTH = 3000

/** The nth (1-based, chronological) log this actor wrote for this game. */
async function loadLog(handle: string, slug: string, n: number) {
	const actor = await resolveActor(handle)
	const repo = publicAgent(actor.pds)
	// listLogs returns newest first; flip for chronological numbering.
	const logs = (await listLogs(repo, actor.did, { slug })).toReversed()
	const log = logs[n - 1]
	return { actor, repo, log: log ?? null, total: logs.length }
}

type LoadedLog = Awaited<ReturnType<typeof loadLog>>

/**
 * Whether the viewer may comment, by the log's replygate. Follow checks read
 * whichever repo holds the follow: the viewer's own through their agent, the
 * author's through the public one.
 */
async function viewerMayComment(
	{ actor, repo, log }: LoadedLog,
	replygate: RespawnReplygateRecord | null | undefined,
	viewer: { did: string; agent: Agent },
): Promise<boolean> {
	if (!log) return false
	const agentFor = (did: string) =>
		did === viewer.did ? viewer.agent : did === actor.did ? repo : null
	return mayComment({
		viewerDid: viewer.did,
		authorDid: actor.did,
		replygate,
		log: log.value,
		follows: async (follower, subject) => {
			const agent = agentFor(follower)
			return agent ? (await findFollow(agent, follower, subject).catch(() => null)) !== null : false
		},
	})
}

/** The comment a form field names, if it's a comment at all. */
function commentUriFrom(form: FormData, field = 'uri'): AtUri | null {
	try {
		const uri = new AtUri(String(form.get(field) ?? ''))
		return uri.collection === RESPAWN_COMMENT_COLLECTION && uri.rkey ? uri : null
	} catch {
		return null
	}
}

const logNumber = (n: string | undefined) => (n ? Number(n) : 1)

/** The comment text a form sent, or why it can't be posted. */
function commentTextFrom(form: FormData): { text: string } | { error: string } {
	const text = String(form.get('text') ?? '').trim()
	if (!text) return { error: 'Comment cannot be empty.' }
	if (text.length > MAX_COMMENT_LENGTH) return { error: 'Comment is too long.' }
	return { text }
}

/** A comment from its writer's repo, wherever that is. */
async function fetchComment(uri: AtUri) {
	const actor = await resolveActor(uri.host)
	return getRecordOrNull<RespawnCommentRecord>(
		publicAgent(actor.pds),
		actor.did,
		RESPAWN_COMMENT_COLLECTION,
		uri.rkey,
	)
}

export const load: PageServerLoad = async ({ params, locals, setHeaders, fetch }) => {
	const n = logNumber(params.n)

	let loaded
	try {
		loaded = await loadLog(params.handle, params.slug, n)
	} catch {
		error(404, 'Account not found')
	}
	const { actor, repo, log, total } = loaded
	if (!log) error(404, 'Log not found')
	const { agent, user } = locals
	const isSelf = user?.did === actor.did
	// Only a review can be liked or commented on.
	const interactive = hasReview(log.value)

	// Replygate record shares the log's rkey. Enforcement is advisory until
	// HappyView can apply it on read.
	const handle = actor.handle ?? actor.did
	const media = log.value.media ?? []
	const [profile, replygate, viewerLike, photos, comments, gameRecord] = await Promise.all([
		getRecordOrNull<RespawnProfileRecord>(repo, actor.did, Collections.profile, 'self'),
		getRecordOrNull<RespawnReplygateRecord>(repo, actor.did, Collections.replygate, log.rkey),
		user && agent ? findLike(agent, user.did, log.uri) : null,
		// Checked against Grain as it is now: deleted photos drop out, edited ones show as edited.
		media.length
			? resolveLogMedia(
					repo,
					{ did: actor.did, handle, blobUrl: getBlobUrl(actor.pds, actor.did) },
					media,
				)
					.then(visiblePhotos)
					.catch((err) => {
						console.error('[log] grain media failed', err)
						return []
					})
			: [],
		// The author sees the comments they hid, so they can unhide them.
		interactive ? loadComments(log.uri, { includeHidden: isSelf }, fetch) : null,
		// Logs are written without a cover; it lives on the author's game record.
		log.value.cover
			? null
			: loadGameRecord(repo, actor.did, log.value.game.igdbId).catch(() => null),
	])
	// Absent `allow` means anyone; `[]` means no one; otherwise a union of rules.
	const allow = replygate?.value.allow
	const commentsClosed = allow?.length === 0
	const commentsLimited = Boolean(allow?.length)
	const viewerCanComment =
		user && agent && interactive
			? await viewerMayComment(loaded, replygate?.value, { did: user.did, agent })
			: false

	// A signed-in viewer can like or comment from here, and the like state is part
	// of this payload, so only the logged-out view is safe to hold. Set only once
	// the load has succeeded, so a resolve failure — which surfaces as a 404 —
	// isn't held for a minute.
	cachePageData(setHeaders, { viewerCanMutate: Boolean(locals.user) })

	return {
		handle,
		authorDid: actor.did,
		displayName: profile?.value.displayName || handle,
		avatarUrl: avatarUrlForBlob(actor.pds, actor.did, profile?.value.avatar),
		log: toPlainRecord(log.value),
		coverUrl: blobUrl(actor.pds, actor.did, (log.value.cover ?? gameRecord?.cover)?.image),
		photos,
		logUri: log.uri,
		logCid: log.cid,
		n,
		total,
		interactive,
		commentsClosed,
		commentsLimited,
		viewerCanComment,
		comments: comments ?? { comments: [], count: 0, cursor: null },
		viewerDid: user?.did ?? null,
		isSelf,
		isLoggedIn: !!user,
		// Whether the viewer liked this log, not `log.liked` (the author liking the game).
		viewerLiked: viewerLike !== null,
	}
}

export const actions: Actions = {
	like: async ({ params, locals, request }) => {
		if (!locals.user || !locals.agent) redirect(303, '/login')
		const { agent, user } = locals
		// The button has already flipped, so it sends the state it wants rather than
		// asking for a toggle: rapid taps then settle on the last one, not on parity.
		const liked = (await request.formData()).get('liked') === 'true'
		try {
			const { log } = await loadLog(params.handle, params.slug, logNumber(params.n))
			if (!log) return fail(404, { error: 'Log not found.' })
			// Unliking stays open, so a like left behind by a removed review can go.
			if (liked && !hasReview(log.value)) {
				return fail(400, { error: 'Only a log with a review can be liked.' })
			}
			const existing = await findLike(agent, user.did, log.uri)
			if (liked && !existing) await createLike(agent, user.did, { uri: log.uri, cid: log.cid })
			if (!liked && existing) await deleteLike(agent, user.did, existing.rkey)
			return { liked }
		} catch (err) {
			console.error('[log] like failed', err)
			return fail(500, { error: 'Could not update like. Try again.' })
		}
	},
	comment: async ({ params, locals, request }) => {
		if (!locals.user || !locals.agent) redirect(303, '/login')
		const { agent, user } = locals

		const form = await request.formData()
		const sent = commentTextFrom(form)
		if ('error' in sent) return fail(400, { error: sent.error })
		const parentUri = form.get('parent') ? commentUriFrom(form, 'parent') : null
		if (form.get('parent') && !parentUri) return fail(400, { error: 'Not a comment.' })

		try {
			const loaded = await loadLog(params.handle, params.slug, logNumber(params.n))
			const { actor, repo, log } = loaded
			if (!log) return fail(404, { error: 'Log not found.' })
			if (!hasReview(log.value)) {
				return fail(400, { error: 'Only a log with a review can be commented on.' })
			}
			const replygate = await getRecordOrNull<RespawnReplygateRecord>(
				repo,
				actor.did,
				Collections.replygate,
				log.rkey,
			)
			// Replies follow the same gate as comments.
			if (!(await viewerMayComment(loaded, replygate?.value, { did: user.did, agent }))) {
				return fail(403, { error: 'The author has limited who can comment on this log.' })
			}
			// The parent's CID comes from its record, not the form, so the ref is current.
			const parent = parentUri ? await fetchComment(parentUri) : null
			if (parentUri) {
				const refusal = replyRefusal(parent, log.uri, replygate?.value.hiddenComments)
				if (refusal) return fail(400, { error: refusal })
			}
			const created = await createComment(agent, user.did, {
				text: sent.text,
				subject: { uri: log.uri, cid: log.cid },
				parent: parent ? { uri: parent.uri, cid: parent.cid } : undefined,
			})
			// The appview picks the comment up off Jetstream a moment later, so the
			// page shows this copy until a reload finds the indexed one.
			const { actorFor } = await hydrateActors([user.did])
			return {
				commented: hydrateComment(
					{ uri: created.uri, cid: created.cid, did: user.did, record: created.record },
					actorFor(user.did),
				),
			}
		} catch (err) {
			console.error('[log] comment failed', err)
			return fail(500, { error: 'Could not post comment. Try again.' })
		}
	},
	editComment: async ({ params, locals, request }) => {
		if (!locals.user || !locals.agent) redirect(303, '/login')
		const { agent, user } = locals
		const form = await request.formData()
		const uri = commentUriFrom(form)
		if (!uri) return fail(400, { error: 'Not a comment.' })
		if (uri.host !== user.did) return fail(403, { error: 'You can only edit your own comments.' })
		const sent = commentTextFrom(form)
		if ('error' in sent) return fail(400, { error: sent.error })

		try {
			const { actor, repo, log } = await loadLog(params.handle, params.slug, logNumber(params.n))
			if (!log) return fail(404, { error: 'Log not found.' })
			const [existing, replygate] = await Promise.all([
				getRecordOrNull<RespawnCommentRecord>(
					agent,
					user.did,
					RESPAWN_COMMENT_COLLECTION,
					uri.rkey,
				),
				getRecordOrNull<RespawnReplygateRecord>(repo, actor.did, Collections.replygate, log.rkey),
			])
			if (existing?.value.subject?.uri !== log.uri) {
				return fail(404, { error: 'Comment not found.' })
			}
			if (replygate?.value.hiddenComments?.includes(existing.uri)) {
				return fail(403, { error: 'The author has removed this comment, so it can’t be edited.' })
			}
			const updated = await updateComment(agent, user.did, existing, sent.text)
			return {
				edited: {
					uri: updated.uri,
					cid: updated.cid,
					text: updated.record.text,
					updatedAt: updated.record.updatedAt,
				},
			}
		} catch (err) {
			if ((err as { error?: unknown } | null)?.error === 'InvalidSwap') {
				return fail(409, { error: 'This comment changed somewhere else. Reload and try again.' })
			}
			console.error('[log] edit comment failed', err)
			return fail(500, { error: 'Could not save comment. Try again.' })
		}
	},
	deleteComment: async ({ locals, request }) => {
		if (!locals.user || !locals.agent) redirect(303, '/login')
		const { agent, user } = locals
		const uri = commentUriFrom(await request.formData())
		if (!uri) return fail(400, { error: 'Not a comment.' })
		// A comment lives in its writer's repo, so only they can delete it.
		if (uri.host !== user.did) return fail(403, { error: 'You can only delete your own comments.' })
		try {
			await deleteComment(agent, user.did, uri.rkey)
			return { deleted: uri.toString() }
		} catch (err) {
			console.error('[log] delete comment failed', err)
			return fail(500, { error: 'Could not delete comment. Try again.' })
		}
	},
	hideComment: async ({ params, locals, request }) => {
		if (!locals.user || !locals.agent) redirect(303, '/login')
		const { agent, user } = locals
		const form = await request.formData()
		const uri = commentUriFrom(form)
		if (!uri) return fail(400, { error: 'Not a comment.' })
		const hidden = form.get('hidden') === 'true'
		try {
			const { actor, log } = await loadLog(params.handle, params.slug, logNumber(params.n))
			if (!log) return fail(404, { error: 'Log not found.' })
			if (actor.did !== user.did) {
				return fail(403, { error: 'Only the author can hide comments.' })
			}
			await setCommentHidden(agent, user.did, log, uri.toString(), hidden)
			return { hidden }
		} catch (err) {
			if (err instanceof HiddenCommentLimitError) return fail(400, { error: err.message })
			console.error('[log] hide comment failed', err)
			return fail(500, { error: 'Could not update comment. Try again.' })
		}
	},
	moreComments: async ({ params, locals, request, fetch }) => {
		const cursor = String((await request.formData()).get('cursor') ?? '')
		if (!cursor) return fail(400, { error: 'Nothing more to load.' })
		try {
			const { actor, log } = await loadLog(params.handle, params.slug, logNumber(params.n))
			if (!log) return fail(404, { error: 'Log not found.' })
			const includeHidden = locals.user?.did === actor.did
			return { more: await loadComments(log.uri, { includeHidden, cursor }, fetch) }
		} catch (err) {
			console.error('[log] more comments failed', err)
			return fail(500, { error: 'Could not load more comments.' })
		}
	},
}
