import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@atproto/api'
import {
	HiddenCommentLimitError,
	MAX_HIDDEN_COMMENTS,
	mayComment,
	mentionedDids,
	replyRefusal,
	toggleHidden,
	updateComment,
	type RespawnCommentRecord,
} from './comment'
import { REPLY_RULE_TYPES } from './log'

const AUTHOR = 'did:plc:author' as const
const VIEWER = 'did:plc:viewer' as const
const gate = (...rules: Array<keyof typeof REPLY_RULE_TYPES>) => ({
	allow: rules.map((rule) => ({ $type: REPLY_RULE_TYPES[rule] })),
})
const mentioning = (did: `did:${string}:${string}`) => ({
	review: {
		text: 'ask @someone',
		facets: [
			{
				index: { byteStart: 4, byteEnd: 12 },
				features: [{ $type: 'social.respawn.richtext.facet#mention' as const, did }],
			},
		],
	},
})
const noReviewMentions = { review: { text: 'Great.' } }

describe('toggleHidden', () => {
	it('adds and removes a uri', () => {
		expect(toggleHidden([], 'at://a', true)).toEqual(['at://a'])
		expect(toggleHidden(['at://a', 'at://b'], 'at://a', false)).toEqual(['at://b'])
	})

	it('returns the same array when nothing changes', () => {
		const current = ['at://a']
		expect(toggleHidden(current, 'at://a', true)).toBe(current)
		expect(toggleHidden(current, 'at://b', false)).toBe(current)
	})

	it('refuses to hide past the lexicon cap, but still unhides', () => {
		const full = Array.from({ length: MAX_HIDDEN_COMMENTS }, (_, i) => `at://${i}`)
		expect(() => toggleHidden(full, 'at://new', true)).toThrow(HiddenCommentLimitError)
		expect(toggleHidden(full, 'at://0', false)).toHaveLength(MAX_HIDDEN_COMMENTS - 1)
	})
})

describe('mentionedDids', () => {
	it('collects mention facets from the review', () => {
		expect(mentionedDids(mentioning(VIEWER))).toEqual(new Set([VIEWER]))
		expect(mentionedDids({})).toEqual(new Set())
	})
})

describe('mayComment', () => {
	const ask = (replygate: { allow?: Array<{ $type: string }> } | null, opts = {}) => {
		const follows = vi.fn(async () => false)
		const args = {
			viewerDid: VIEWER,
			authorDid: AUTHOR,
			replygate,
			log: noReviewMentions,
			follows,
			...opts,
		}
		return { result: mayComment(args), follows: args.follows }
	}

	it('lets anyone comment without a replygate or without `allow`', async () => {
		expect(await ask(null).result).toBe(true)
		expect(await ask({}).result).toBe(true)
	})

	it('lets no one but the author comment when `allow` is empty', async () => {
		expect(await ask({ allow: [] }).result).toBe(false)
		expect(await ask({ allow: [] }, { viewerDid: AUTHOR }).result).toBe(true)
	})

	it('checks the follow in the right direction for each rule', async () => {
		const follows = vi.fn(async (follower: string) => follower === VIEWER)
		expect(await ask(gate('followers'), { follows }).result).toBe(true)
		expect(follows).toHaveBeenLastCalledWith(VIEWER, AUTHOR)

		follows.mockClear()
		expect(await ask(gate('following'), { follows }).result).toBe(false)
		expect(follows).toHaveBeenLastCalledWith(AUTHOR, VIEWER)
	})

	it('allows a mentioned account without asking about follows', async () => {
		const { result, follows } = ask(gate('mention', 'followers'), { log: mentioning(VIEWER) })
		expect(await result).toBe(true)
		expect(follows).not.toHaveBeenCalled()
	})

	it('refuses when no rule matches', async () => {
		expect(await ask(gate('mention', 'followers', 'following')).result).toBe(false)
	})
})

describe('updateComment', () => {
	const LOG = { uri: 'at://did:plc:author/social.respawn.feed.log/1', cid: 'loghash' }
	const PARENT = { uri: 'at://did:plc:other/social.respawn.feed.comment/1', cid: 'parenthash' }
	const existing = {
		uri: `at://${VIEWER}/social.respawn.feed.comment/abc`,
		cid: 'oldhash',
		rkey: 'abc',
		value: {
			$type: 'social.respawn.feed.comment',
			text: 'Old text @sam',
			facets: [{ index: { byteStart: 9, byteEnd: 13 }, features: [] }],
			subject: LOG,
			parent: PARENT,
			createdAt: '2026-11-01T00:00:00.000Z',
		},
	} as const satisfies { value: RespawnCommentRecord } & Record<string, unknown>

	function fakeAgent() {
		const putRecord = vi.fn(async () => ({ data: { uri: existing.uri, cid: 'newhash' } }))
		const agent = { com: { atproto: { repo: { putRecord } } } } as unknown as Agent
		return { agent, putRecord }
	}

	it('keeps where the comment sits and what it answers, and stamps the edit', async () => {
		const { agent, putRecord } = fakeAgent()
		const now = new Date('2026-11-29T12:00:00.000Z')
		const result = await updateComment(agent, VIEWER, existing, 'New text', now)

		expect(putRecord).toHaveBeenCalledWith({
			repo: VIEWER,
			collection: 'social.respawn.feed.comment',
			rkey: 'abc',
			record: {
				$type: 'social.respawn.feed.comment',
				text: 'New text',
				subject: LOG,
				parent: PARENT,
				createdAt: '2026-11-01T00:00:00.000Z',
				updatedAt: '2026-11-29T12:00:00.000Z',
			},
			swapRecord: 'oldhash',
		})
		expect(result.cid).toBe('newhash')
	})

	it('drops facets, whose offsets belonged to the old text', async () => {
		const { agent } = fakeAgent()
		const { record } = await updateComment(agent, VIEWER, existing, 'New text')
		expect(record).not.toHaveProperty('facets')
	})
})

const LOG_URI = 'at://did:plc:author/social.respawn.feed.log/1'
const parent = (subject = LOG_URI) => ({
	uri: 'at://did:plc:other/social.respawn.feed.comment/1',
	value: { subject: { uri: subject, cid: 'x' } },
})

describe('replyRefusal', () => {
	it('allows a visible comment on the same log', () => {
		expect(replyRefusal(parent(), LOG_URI)).toBeNull()
	})

	it('refuses a missing comment, or one on another log', () => {
		expect(replyRefusal(null, LOG_URI)).toMatch(/isn’t on this log/)
		expect(replyRefusal(parent('at://did:plc:author/social.respawn.feed.log/2'), LOG_URI)).toMatch(
			/isn’t on this log/,
		)
	})

	it('refuses a comment the log author hid', () => {
		expect(replyRefusal(parent(), LOG_URI, [parent().uri])).toMatch(/removed/)
	})
})
