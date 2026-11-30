import type { Agent } from '@atproto/api'
import { Collections } from '@respawn-social/lexicons'
import type { StrongRef } from '$lib/atproto/like'
import {
	REPLY_RULE_TYPES,
	RESPAWN_REPLYGATE_COLLECTION,
	type RespawnLogRecord,
	type RespawnReplygateRecord,
} from '$lib/atproto/log'
import { getRecordOrNull, type RecordEnvelope } from '$lib/atproto/records'
import type { Facet } from '$lib/richtext/types'

export const RESPAWN_COMMENT_COLLECTION = Collections.comment

/** `hiddenComments` is capped by the replygate lexicon. */
export const MAX_HIDDEN_COMMENTS = 50

export interface RespawnCommentRecord {
	$type?: typeof RESPAWN_COMMENT_COLLECTION
	text: string
	facets?: Facet[]
	/** The root log or list being commented on. */
	subject: StrongRef
	/** Optional parent comment, for threaded replies. */
	parent?: StrongRef
	createdAt: string
	/** Set when the commenter edits it. */
	updatedAt?: string
}

/** Comment on a log or list. The record lives in the commenter's repo. */
export async function createComment(
	agent: Agent,
	did: string,
	{ text, subject, parent }: { text: string; subject: StrongRef; parent?: StrongRef },
): Promise<{ uri: string; cid: string; record: RespawnCommentRecord }> {
	const record = {
		$type: RESPAWN_COMMENT_COLLECTION,
		text,
		subject,
		parent,
		createdAt: new Date().toISOString(),
	} satisfies RespawnCommentRecord
	const res = await agent.com.atproto.repo.createRecord({
		repo: did,
		collection: RESPAWN_COMMENT_COLLECTION,
		record,
	})
	return { uri: res.data.uri, cid: res.data.cid, record }
}

/**
 * Replace a comment's text, keeping where it sits (`createdAt`) and what it
 * answers (`subject`, `parent`). Facets are dropped: their byte offsets
 * belonged to the old text. `swapRecord` makes a concurrent edit fail rather
 * than one silently overwriting the other.
 */
export async function updateComment(
	agent: Agent,
	did: string,
	existing: RecordEnvelope<RespawnCommentRecord>,
	text: string,
	now = new Date(),
): Promise<{ uri: string; cid: string; record: RespawnCommentRecord }> {
	const { facets: _facets, ...kept } = existing.value
	const record = {
		...kept,
		$type: RESPAWN_COMMENT_COLLECTION,
		text,
		updatedAt: now.toISOString(),
	} satisfies RespawnCommentRecord
	const res = await agent.com.atproto.repo.putRecord({
		repo: did,
		collection: RESPAWN_COMMENT_COLLECTION,
		rkey: existing.rkey,
		record,
		swapRecord: existing.cid || undefined,
	})
	return { uri: res.data.uri, cid: res.data.cid, record }
}

/**
 * Why a comment can't be replied to on this log, or null if it can: it has to
 * be on the same subject, and not hidden by the log's author.
 */
export function replyRefusal(
	parent: { uri: string; value: Pick<RespawnCommentRecord, 'subject'> } | null,
	logUri: string,
	hiddenComments: readonly string[] = [],
): string | null {
	if (!parent || parent.value.subject?.uri !== logUri) return 'That comment isn’t on this log.'
	if (hiddenComments.includes(parent.uri)) return 'The author has removed that comment.'
	return null
}

export async function deleteComment(agent: Agent, did: string, rkey: string): Promise<void> {
	await agent.com.atproto.repo.deleteRecord({
		repo: did,
		collection: RESPAWN_COMMENT_COLLECTION,
		rkey,
	})
}

export class HiddenCommentLimitError extends Error {
	constructor() {
		super(`A log can hide at most ${MAX_HIDDEN_COMMENTS} comments.`)
		this.name = 'HiddenCommentLimitError'
	}
}

/** The next `hiddenComments` list, or the same array when nothing changes. */
export function toggleHidden(current: string[], commentUri: string, hidden: boolean): string[] {
	const has = current.includes(commentUri)
	if (hidden === has) return current
	if (!hidden) return current.filter((uri) => uri !== commentUri)
	if (current.length >= MAX_HIDDEN_COMMENTS) throw new HiddenCommentLimitError()
	return [...current, commentUri]
}

/**
 * Hide or unhide a comment on the author's own log, via the log's replygate
 * record. A log with no replygate gets one that leaves `allow` absent, so
 * hiding a comment doesn't also limit who can comment.
 */
export async function setCommentHidden(
	agent: Agent,
	did: string,
	log: { uri: string; rkey: string },
	commentUri: string,
	hidden: boolean,
): Promise<void> {
	const existing = await getRecordOrNull<RespawnReplygateRecord>(
		agent,
		did,
		RESPAWN_REPLYGATE_COLLECTION,
		log.rkey,
	)
	const current = existing?.value.hiddenComments ?? []
	const next = toggleHidden(current, commentUri, hidden)
	if (next === current) return

	const record: RespawnReplygateRecord = {
		...existing?.value,
		$type: RESPAWN_REPLYGATE_COLLECTION,
		subject: existing?.value.subject ?? log.uri,
		hiddenComments: next,
		createdAt: existing?.value.createdAt ?? new Date().toISOString(),
	}
	await agent.com.atproto.repo.putRecord({
		repo: did,
		collection: RESPAWN_REPLYGATE_COLLECTION,
		rkey: log.rkey,
		record: record as unknown as Record<string, unknown>,
		// Two tabs hiding at once must not drop each other's change.
		swapRecord: existing?.cid || undefined,
	})
}

const MENTION_TYPE = 'social.respawn.richtext.facet#mention'

/** DIDs mentioned in a log's review. */
export function mentionedDids(log: Pick<RespawnLogRecord, 'review'>): Set<string> {
	const dids = new Set<string>()
	for (const facet of log.review?.facets ?? []) {
		for (const feature of facet.features) {
			if (feature.$type === MENTION_TYPE && 'did' in feature) dids.add(feature.did)
		}
	}
	return dids
}

/**
 * Whether the replygate lets `viewerDid` comment, by the same rules the
 * appview applies on read (`services/appview/getComments.lua`). This is a
 * courtesy so the comment box can refuse up front; the appview is what
 * actually keeps a disallowed comment out of view.
 *
 * `follows(follower, subject)` is asked only for the rules that need it.
 */
export async function mayComment({
	viewerDid,
	authorDid,
	replygate,
	log,
	follows,
}: {
	viewerDid: string
	authorDid: string
	replygate: Pick<RespawnReplygateRecord, 'allow'> | null | undefined
	log: Pick<RespawnLogRecord, 'review'>
	follows: (follower: string, subject: string) => Promise<boolean>
}): Promise<boolean> {
	if (viewerDid === authorDid) return true
	const allow = replygate?.allow
	if (!allow) return true
	const rules = new Set(allow.map((rule) => rule.$type))
	if (rules.has(REPLY_RULE_TYPES.mention) && mentionedDids(log).has(viewerDid)) return true
	if (rules.has(REPLY_RULE_TYPES.followers) && (await follows(viewerDid, authorDid))) return true
	if (rules.has(REPLY_RULE_TYPES.following) && (await follows(authorDid, viewerDid))) return true
	return false
}
