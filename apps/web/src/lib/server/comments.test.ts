import { describe, expect, it } from 'vitest'
import { hydrateComment } from './comments'

const author = {
	did: 'did:plc:sam',
	handle: 'sam.respawn.social',
	displayName: 'Sam',
	pronouns: null,
	avatarUrl: null,
}
const view = (record: Record<string, unknown>, hidden?: boolean) => ({
	uri: 'at://did:plc:sam/social.respawn.feed.comment/1',
	cid: 'hash',
	did: 'did:plc:sam',
	record: {
		text: 'Hi',
		subject: { uri: 'at://did:plc:alex/social.respawn.feed.log/1', cid: 'log' },
		createdAt: '2026-11-01T00:00:00.000Z',
		...record,
	},
	hidden,
})

describe('hydrateComment', () => {
	it('carries the parent ref and edit time', () => {
		const parent = { uri: 'at://did:plc:jordan/social.respawn.feed.comment/9', cid: 'p' }
		const comment = hydrateComment(view({ parent, updatedAt: '2026-11-02T00:00:00.000Z' }), author)
		expect(comment.parent).toEqual(parent)
		expect(comment.updatedAt).toBe('2026-11-02T00:00:00.000Z')
		expect(comment.hidden).toBe(false)
	})

	it('treats a missing or malformed parent as none', () => {
		expect(hydrateComment(view({}), author).parent).toBeNull()
		expect(hydrateComment(view({ parent: { cid: 'p' } }), author).parent).toBeNull()
		expect(hydrateComment(view({}), author).updatedAt).toBeNull()
	})

	it('keeps the hidden flag', () => {
		expect(hydrateComment(view({}, true), author).hidden).toBe(true)
	})
})
