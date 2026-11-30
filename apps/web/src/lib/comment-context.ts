import { commentAnchor, type ReplyContext } from '$lib/components/comment-item.svelte'
import type { HydratedComment } from '$lib/server/comments'

/**
 * What a reply's “replying to” line says, from the comments already on the
 * page. Comments load oldest first and a parent is always older than its
 * reply, so a parent that isn't here is one the viewer can't see: deleted,
 * hidden by the log's author, or left out by the replygate. The appview can't
 * yet say which, so the line stays neutral.
 */
export function replyContext(
	comment: Pick<HydratedComment, 'parent'>,
	byUri: ReadonlyMap<string, Pick<HydratedComment, 'uri' | 'author'>>,
): ReplyContext | null {
	if (!comment.parent) return null
	const parent = byUri.get(comment.parent.uri)
	if (!parent) return { kind: 'gone', text: 'a comment' }
	const { displayName, handle, did } = parent.author
	return {
		kind: 'comment',
		name: displayName ?? handle ?? did,
		href: `#${commentAnchor(parent.uri)}`,
	}
}
