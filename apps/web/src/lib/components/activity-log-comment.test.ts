import { render } from '@testing-library/svelte'
import { describe, expect, it, vi } from 'vitest'
import ActivityLogComment from './activity-log-comment.svelte'

vi.mock('$app/state', () => ({ page: { data: { user: { did: 'did:plc:me' } } } }))

const sam = { did: 'did:plc:sam', name: 'Sam', url: '/sam.test/' }
const me = { did: 'did:plc:me', name: 'Me', url: '/me.test/' }
const game = { igdbId: 1, slug: 'hades', title: 'Hades' }
const createdAt = '2026-10-01T00:00:00Z'
const comment = { uri: 'at://did:plc:sam/social.respawn.feed.comment/c', text: 'So true.' }

describe('activity-log-comment', () => {
	it('says "your review" and quotes the comment', () => {
		const { container } = render(ActivityLogComment, {
			actor: sam,
			log: { url: '/me.test/game/hades/', author: me, record: { game, createdAt } },
			comment,
		})
		const text = container.textContent?.replace(/\s+/g, ' ')
		expect(text).toContain('Sam commented on your review of Hades')
		expect(container.querySelector('blockquote')?.textContent).toContain('So true.')
	})

	it('names the author when the viewer commented', () => {
		const { container } = render(ActivityLogComment, {
			actor: me,
			log: {
				url: '/zed.test/game/hades/',
				author: { did: 'did:plc:zed', name: 'Zed', url: '/zed.test/' },
				record: { game, createdAt },
			},
			comment,
		})
		expect(container.textContent?.replace(/\s+/g, ' ').trim()).toMatch(
			/^You commented on Zed’s review of Hades/,
		)
	})
})
