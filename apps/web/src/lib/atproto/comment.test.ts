import { describe, expect, it, vi } from 'vitest'
import {
	HiddenCommentLimitError,
	MAX_HIDDEN_COMMENTS,
	mayComment,
	mentionedDids,
	toggleHidden,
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
