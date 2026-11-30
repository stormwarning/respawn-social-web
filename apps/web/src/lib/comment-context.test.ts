import { describe, expect, it } from 'vitest'
import { replyContext } from './comment-context'

const author = (did: string, handle: string | null, displayName: string | null) => ({
	did,
	handle,
	displayName,
	pronouns: null,
	avatarUrl: null,
})

const parent = {
	uri: 'at://did:plc:sam/social.respawn.feed.comment/3kparent',
	author: author('did:plc:sam', 'sam.respawn.social', 'Sam'),
}
const byUri = new Map([[parent.uri, parent]])

describe('replyContext', () => {
	it('is null for a top-level comment', () => {
		expect(replyContext({ parent: null }, byUri)).toBeNull()
	})

	it('links to a parent on the page', () => {
		expect(replyContext({ parent: { uri: parent.uri, cid: 'x' } }, byUri)).toEqual({
			kind: 'comment',
			name: 'Sam',
			href: '#comment-3kparent',
		})
	})

	it('falls back to the handle, then the DID', () => {
		const handleOnly = { ...parent, author: author('did:plc:sam', 'sam.respawn.social', null) }
		const didOnly = { ...parent, author: author('did:plc:sam', null, null) }
		const ref = { parent: { uri: parent.uri, cid: 'x' } }
		expect(replyContext(ref, new Map([[parent.uri, handleOnly]]))).toMatchObject({
			name: 'sam.respawn.social',
		})
		expect(replyContext(ref, new Map([[parent.uri, didOnly]]))).toMatchObject({
			name: 'did:plc:sam',
		})
	})

	it('stays neutral about a parent the viewer can’t see', () => {
		const missing = { parent: { uri: 'at://did:plc:x/social.respawn.feed.comment/gone', cid: 'x' } }
		expect(replyContext(missing, byUri)).toEqual({ kind: 'gone', text: 'a comment' })
	})
})
