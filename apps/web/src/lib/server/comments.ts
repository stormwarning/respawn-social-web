import type { StrongRef } from '$lib/atproto/like'
import { appviewEnabled, getComments, type CommentView } from '$lib/server/appview'
import { hydrateActors, type FeedActor } from '$lib/server/feed'

/** A comment as the log page renders it. */
export interface HydratedComment {
	uri: string
	cid: string
	author: FeedActor
	text: string
	createdAt: string
	/** Set when the commenter has edited it. */
	updatedAt: string | null
	/** The comment this one replies to. */
	parent: StrongRef | null
	/** The log's author hid it. Only ever set on the author's own view. */
	hidden: boolean
}

export interface CommentList {
	comments: HydratedComment[]
	/** Visible comments in total, which can exceed `comments.length` when paged. */
	count: number
	cursor: string | null
}

const EMPTY: CommentList = { comments: [], count: 0, cursor: null }

export function hydrateComment(view: CommentView, author: FeedActor): HydratedComment {
	return {
		uri: view.uri,
		cid: view.cid,
		author,
		text: view.record.text,
		createdAt: view.record.createdAt,
		updatedAt: view.record.updatedAt ?? null,
		// Only a well-formed ref: the record comes from any client.
		parent:
			typeof view.record.parent?.uri === 'string'
				? { uri: view.record.parent.uri, cid: String(view.record.parent.cid ?? '') }
				: null,
		hidden: view.hidden === true,
	}
}

/**
 * Comments on a log from the appview, with their authors filled in. With no
 * appview configured there is nothing to read comments from, so the list is
 * empty rather than an error; an appview failure is logged and shows empty too,
 * so the log itself still renders.
 */
export async function loadComments(
	logUri: string,
	{ includeHidden = false, cursor }: { includeHidden?: boolean; cursor?: string | null } = {},
	fetchFn?: typeof fetch,
): Promise<CommentList> {
	if (!appviewEnabled()) return EMPTY
	let page
	try {
		page = await getComments(logUri, { includeHidden, cursor }, fetchFn)
	} catch (err) {
		console.error('[comments] load failed', err)
		return EMPTY
	}
	const { actorFor } = await hydrateActors(page.comments.map((c) => c.did))
	return {
		comments: page.comments.map((view) => hydrateComment(view, actorFor(view.did))),
		count: page.count,
		cursor: page.cursor ?? null,
	}
}
