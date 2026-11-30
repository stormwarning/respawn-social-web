<script lang="ts">
import CommentItem, { commentAnchor, type ReplyContext } from '$lib/components/comment-item.svelte'
import type { HydratedComment } from '$lib/server/comments'
import type { FeedActor } from '$lib/server/feed'

const MINUTE = 60_000
/** Fixture times count up from here, so oldest-first order matches the fixtures. */
const START = Date.now() - 3 * 24 * 60 * MINUTE

function avatar(seed: string): string {
	return `https://api.dicebear.com/9.x/glass/svg?seed=${seed}`
}

function actor(
	did: string,
	handle: string | null,
	displayName: string | null,
	avatarUrl: string | null = avatar(did),
): FeedActor {
	return { did, handle, displayName, pronouns: null, avatarUrl }
}

const alex = actor('did:plc:alex', 'alex.bsky.social', 'Alex Rivera')
const sam = actor('did:plc:sam', 'sam.respawn.social', 'Sam')
const jordan = actor('did:plc:jordan', 'jordan.dev', 'Jordan')
const riley = actor('did:plc:riley', 'riley.bsky.social', 'Riley')
const casey = actor('did:plc:casey', 'casey.bsky.social', 'Casey')
const noAvatar = actor('did:plc:noavatar', 'quiet.bsky.social', 'Quiet Player', null)
const handleOnly = actor('did:plc:handleonly', 'handle-only.bsky.social', null)
const didOnly = actor('did:plc:7f3kq2xw9vmz4bnh6d1c', null, null)
const longName = actor(
	'did:plc:longname',
	'long.bsky.social',
	'Bartholomew “Speedrun Any%” Featherstonehaugh-Wigglesworth III',
)

/** Alex wrote the log every scenario's comments are on. */
const logAuthor = alex

const roles = [
	{ id: 'author', label: 'Alex (log author)', did: alex.did },
	{ id: 'sam', label: 'Sam (commenter)', did: sam.did },
	{ id: 'jordan', label: 'Jordan (commenter)', did: jordan.did },
	{ id: 'reader', label: 'Riley (reader)', did: riley.did },
	{ id: 'signed-out', label: 'Signed out', did: null },
] as const

/** A comment plus the state the appview decides visibility from. */
interface DemoComment {
	uri: string
	author: FeedActor
	text: string
	createdAt: string
	/** Parent comment uri; the record's `parent` strongRef. */
	parent?: string
	/** The commenter deleted the record. */
	deleted?: boolean
	/** Listed in the log author's replygate `hiddenComments`. */
	hidden?: boolean
	/** When the commenter last edited it; would be a new `updatedAt` on the record. */
	editedAt?: string
	/** Likes from people outside the demo's roles. */
	likes?: number
	/** Roles that liked it here; the Like button adds and removes the viewer. */
	likedBy?: string[]
	/**
	 * The commenter falls outside the replygate's current `allow` rules, which
	 * were tightened at some point: before or after this comment was posted.
	 */
	outsideGate?: 'posted-before-change' | 'posted-after-change'
}

interface Scenario {
	id: string
	title: string
	/** The decided rule this scenario shows. */
	rule: string
	/** What the code does with this today. */
	today: string
	/** What it would take to get from today to the rule. */
	needs: string[]
	comments: DemoComment[]
	/** `social.respawn.graph.block` records: [blocker, blocked]. */
	blocks?: Array<[blocker: FeedActor, blocked: FeedActor]>
}

type FixtureRow = [n: number, author: FeedActor, text: string, extra?: Partial<DemoComment>]

/** Fixture comments for one scenario; `n` orders them in time, and keys the uri. */
function fixtures(scenario: string, rows: FixtureRow[]): DemoComment[] {
	return rows.map(([n, author, text, extra]) => ({
		uri: uri(scenario, author, n),
		author,
		text,
		createdAt: at(n),
		...extra,
	}))
}

function at(n: number): string {
	return new Date(START + n * 97 * MINUTE).toISOString()
}

function uri(scenario: string, author: FeedActor, n: number): string {
	return `at://${author.did}/social.respawn.feed.comment/${scenario}-${n}`
}

function makeScenarios(): Scenario[] {
	return [
		{
			id: 'flat',
			title: 'Comments',
			rule: 'Flat list, oldest first. Anyone the reply gate allows can reply to or like a comment; the commenter can delete it; the log author can hide it. The total counts every comment, replies included.',
			today:
				'Listing, Delete, and Remove work. Like and Reply render in Proposed but aren’t built.',
			needs: ['Reply and Like actions on `CommentItem`.'],
			comments: fixtures('flat', [
				[1, sam, 'The second act is where it really clicked for me.'],
				[2, jordan, 'Same, I almost bounced off the first few hours.'],
				[3, alex, 'Glad I stuck with it too.'],
			]),
		},
		{
			id: 'replies',
			title: 'Replies',
			rule: 'Replies stay in the flat list, in time order, with a “Replying to” line. They follow the reply gate: anyone who can’t comment can’t reply. In the following feed they read “…replied to a comment on…”. In incoming, the parent commenter gets “…replied to your comment on…” and the log author gets “…replied to a comment on your log”.',
			today:
				'No way to reply: the form never sends `parent`, and `HydratedComment` drops it even though the appview returns the whole record. Replies written by another client already show in the right place — flat, by time — just with no context line.',
			needs: [
				'Keep `parent` on `HydratedComment`, and resolve it against the loaded comments for the context line. A parent on an earlier page needs its author looked up.',
				'Reply button that fills the comment box with a `parent` strongRef; the action checks the parent is on the same subject.',
				'Flat order means today’s pagination and optimistic append keep working as they are.',
				'`getActivity`: a “replied to a comment on” event in `following`; in `incoming`, “replied to your comment on” for the parent commenter and “replied to a comment on your log” for the log author. Today every comment, reply or not, reaches the log author’s `incoming` as “commented on”. When the parent commenter is the log author, one event should win.',
				'The comment action applies `mayComment` to replies too.',
			],
			comments: fixtures('replies', [
				[1, sam, 'Did anyone else get stuck on the observatory puzzle?'],
				[2, jordan, 'Yes! Try going back after the next loop.', { parent: uri('replies', sam, 1) }],
				[3, riley, 'Loved the soundtrack on this one.'],
				[4, sam, 'Oh that worked, thank you.', { parent: uri('replies', jordan, 2) }],
				[5, alex, 'That puzzle took me ages too.', { parent: uri('replies', sam, 1) }],
			]),
		},
		{
			id: 'edited',
			title: 'Edited',
			rule: 'The commenter can edit their comment at any time, unless the log author has removed it. An edited comment keeps its place (by original post date) and shows “Edited”, with the edit date in a tooltip. View as Sam to see Edit.',
			today:
				'There’s no edit. An edit from another client swaps the text silently: records have no edit time to show.',
			needs: [
				'Lexicon: optional `updatedAt` on the comment record, set by our edit. (An edit from another client that doesn’t set it shows no label.)',
				'Edit UI: inline textarea with Save and Cancel; an `editComment` action that `putRecord`s with `swapRecord`, keeping `createdAt`, `subject`, and `parent`, and refuses a hidden comment.',
				'The commenter needs to know their comment is hidden to drop Edit, but the appview only flags hidden comments for the log author today.',
				'An edit changes the CID, so replies’ `parent` and likes’ `subject` strongRefs go stale. Match both by URI only.',
				'Hidden stays hidden: `hiddenComments` is by URI.',
			],
			comments: fixtures('edited', [
				[1, sam, 'The ending was perfect. (Edit: the DLC ending, I mean.)', { editedAt: at(1.4) }],
				[2, jordan, 'Agreed — the DLC ending is the real one.', { parent: uri('edited', sam, 1) }],
				[3, riley, 'Not edited.'],
			]),
		},
		{
			id: 'liked',
			title: 'Liked',
			rule: 'Comments can be liked. The commenter sees the heart and the count; everyone else sees the heart and “Like”. Likes on comments never show in activity. View as Jordan or Riley to see their counts.',
			today:
				'The like lexicon already allows a comment subject, but nothing writes, counts, or shows comment likes. `getActivity` already leaves out likes of anything but a log.',
			needs: [
				'Like button on comments (the small `LikeButton`), with the count only for the commenter.',
				'Appview: the viewer’s own like per comment, and the count for the commenter’s own comments. Likes aren’t indexed yet; the web app scans the viewer’s own repo.',
			],
			comments: fixtures('liked', [
				[1, sam, 'No likes yet.'],
				[2, jordan, 'One like.', { likes: 1 }],
				[3, riley, 'A popular take.', { likes: 12 }],
			]),
		},
		{
			id: 'deleted',
			title: 'Deleted by the commenter',
			rule: 'A deleted comment just vanishes. Replies to it say “Replying to a deleted comment”.',
			today:
				'The record is gone from the commenter’s repo, so the appview drops it, and its replies show with nothing to say what they answered.',
			needs: [
				'A reply whose `parent` isn’t in the results is “a deleted comment” — no tombstones needed. Except: a parent on an earlier page, or one removed by a block, isn’t deleted; the appview has to say which.',
			],
			comments: fixtures('deleted', [
				[1, sam, 'Hot take: the DLC is better than the base game.', { deleted: true }],
				[2, jordan, 'Strongly disagree, but I see why.', { parent: uri('deleted', sam, 1) }],
				[3, riley, 'Unrelated, but what platform did you play on?'],
				[4, sam, 'First!', { deleted: true }],
				[5, alex, 'I’m with Sam here.', { parent: uri('deleted', sam, 1) }],
			]),
		},
		{
			id: 'hidden',
			title: 'Hidden by the log author',
			rule: 'Everyone else sees “The author has removed this comment.”, with the name and time still there but not the text, and can’t like it or reply to it. The commenter sees it as normal. Existing replies are unaffected. Still counted.',
			today:
				'The author sees it dimmed with “Removed” and Restore; everyone else, the commenter included, sees nothing, so replies to it lose their context.',
			needs: [
				'Appview: return hidden comments to everyone, flagged, with the text only for the commenter and the log author. That needs a `viewer` param.',
				'A placeholder row with name and time, without Reply or Like; the like and comment actions refuse hidden comments too.',
				'`count` leaves hidden comments out today; it should count them.',
			],
			comments: fixtures('hidden', [
				[1, sam, 'Nice review.'],
				[2, jordan, 'This game is overrated and so is your review.', { hidden: true }],
				[3, sam, 'Rude.', { parent: uri('hidden', jordan, 2) }],
				[4, riley, 'Adding this to my backlog.'],
			]),
		},
		{
			id: 'author-blocks',
			title: 'Log author blocks a commenter',
			rule: 'Alex has blocked Casey. Casey’s comments are removed entirely, for everyone. Replies to them say “Replying to a removed comment”.',
			today:
				'Blocks do nothing: nothing calls `block()`, the appview doesn’t index blocks, and Casey’s comments show to everyone.',
			needs: [
				'Block button (profile), wired to `block()` / `findBlock()` in `graph.ts`.',
				'Appview: index `social.respawn.graph.block` (Respawn blocks only) and drop comments by anyone the log author blocks, from the list and the count.',
				'The comment action refuses someone the log author has blocked.',
				'Visibility is worked out on read, so unblocking brings the comments back.',
			],
			blocks: [[alex, casey]],
			comments: fixtures('author-blocks', [
				[1, casey, 'You clearly didn’t finish it.'],
				[2, sam, 'They did, it says so right there.', { parent: uri('author-blocks', casey, 1) }],
				[3, casey, 'Whatever.', { parent: uri('author-blocks', sam, 2) }],
				[4, riley, 'Great write-up!'],
			]),
		},
		{
			id: 'viewer-blocks',
			title: 'Viewer blocks a commenter',
			rule: 'Sam has blocked Jordan. Sam sees “You have blocked this user.” in place of Jordan’s comments, and replies to them say “Replying to a blocked user”. Jordan doesn’t see Sam’s comments at all, and replies to them just say “Replying to a comment”. Neither can reply to or like the other. Only the log author’s blocks change the count. View as Sam, then Jordan.',
			today: 'Blocks do nothing; both see each other’s comments, with Reply and Like.',
			needs: [
				'Appview `viewer` param: blocks between the viewer and each commenter, both directions.',
				'Placeholder rows; no Reply or Like between blocked people, enforced in the actions too.',
				'The count stays the same for every viewer, so it can be worked out once per log.',
			],
			blocks: [[sam, jordan]],
			comments: fixtures('viewer-blocks', [
				[1, jordan, 'Honestly this review misses the point.'],
				[2, riley, 'Agreed with Jordan.', { parent: uri('viewer-blocks', jordan, 1) }],
				[3, sam, 'Loved the review, Alex.'],
				[4, jordan, 'Of course you did.', { parent: uri('viewer-blocks', sam, 3) }],
				[5, riley, 'Also, what difficulty did you play on?'],
			]),
		},
		{
			id: 'gate',
			title: 'Reply gate tightened later',
			rule: 'Alex switched comments to followers-only. Jordan (not a follower) commented before the change, so it stays — but Jordan’s later reply, like Riley’s comment, came after, from another client, so both are dropped.',
			today:
				'Rules apply on read, so all of Jordan’s and Riley’s comments vanish for everyone, and Sam’s reply loses its context.',
			needs: [
				'A comment’s `createdAt` is set by the client and can be backdated, so compare HappyView’s index time instead.',
				'Hiding a comment rewrites the replygate (and `setCommentHidden` keeps its `createdAt`), so the gate needs its own time for `allow` changes, e.g. `allowUpdatedAt`.',
				'`mayComment` and the appview rules stay as they are for new comments.',
			],
			comments: fixtures('gate', [
				[1, sam, 'Can’t wait to try this.'],
				[2, jordan, 'Is it worth full price?', { outsideGate: 'posted-before-change' }],
				[3, sam, 'Wait for a sale, honestly.', { parent: uri('gate', jordan, 2) }],
				[4, riley, 'Sneaking in after the change.', { outsideGate: 'posted-after-change' }],
				[
					5,
					jordan,
					'Thanks, will do.',
					{ parent: uri('gate', sam, 3), outsideGate: 'posted-after-change' },
				],
			]),
		},
		{
			id: 'content',
			title: 'Authors and content',
			rule: 'Name falls back to handle, then DID. Text keeps line breaks and wraps long words.',
			today:
				'Works, except mentions and links render as plain text: comments carry `facets`, but `HydratedComment` drops them and the box is a plain textarea.',
			needs: ['Rich text in comments: mentions and links (facets), probably through RichText.'],
			comments: fixtures('content', [
				[1, noAvatar, 'No avatar on this profile.'],
				[2, handleOnly, 'No display name, so the handle shows.'],
				[3, didOnly, 'No profile at all, so the DID shows.'],
				[4, longName, 'A very long display name.'],
				[5, sam, 'Line one.\nLine two.\n\nAfter a blank line.'],
				[
					6,
					jordan,
					'@sam.respawn.social you should read this https://example.com/a/really/long/link/that/should/wrap/without/breaking/the/layout/of/the/page',
				],
			]),
		},
	]
}

let scenarios = $state(makeScenarios())
let roleId = $state<(typeof roles)[number]['id']>('author')
let viewerDid = $derived(roles.find((role) => role.id === roleId)?.did ?? null)
let isLogAuthor = $derived(viewerDid === logAuthor.did)
let lastError = $state<string | null>(null)

function nameOf(person: FeedActor): string {
	return person.displayName ?? person.handle ?? person.did
}

function hydrated(comment: DemoComment, hidden: boolean): HydratedComment {
	return {
		uri: comment.uri,
		cid: 'demo',
		author: comment.author,
		text: comment.text,
		createdAt: comment.createdAt,
		updatedAt: comment.editedAt ?? null,
		parent: comment.parent ? { uri: comment.parent, cid: 'demo' } : null,
		hidden,
	}
}

function byTime(a: DemoComment, b: DemoComment): number {
	return a.createdAt.localeCompare(b.createdAt)
}

/** Today's rules (`getComments.lua`): blocks ignored, the gate applied to every comment. */
function todayView(scenario: Scenario): HydratedComment[] {
	return scenario.comments
		.filter((c) => !c.deleted && !c.outsideGate && (!c.hidden || isLogAuthor))
		.toSorted(byTime)
		.map((c) => hydrated(c, Boolean(c.hidden)))
}

/** Today's `count`: visible comments, hidden ones left out. */
function todayCount(scenario: Scenario): number {
	return scenario.comments.filter((c) => !c.deleted && !c.outsideGate && !c.hidden).length
}

/**
 * Decided: replies and hidden comments count; deleted ones and those removed
 * by the log author's block (or dropped by the gate) don't. Only the log
 * author's blocks count, so it's the same for every viewer.
 */
function proposedCount(scenario: Scenario): number {
	return scenario.comments.filter((c) => {
		const fate = fateOf(scenario, c)
		return fate !== 'deleted' && fate !== 'removed'
	}).length
}

/** How one comment comes out for the current viewer, under the decided rules. */
type Fate =
	| 'shown'
	/** Gone, and replies say why. */
	| 'deleted'
	| 'removed'
	/** The commenter blocked the viewer. */
	| 'blocked-by'
	/** A placeholder row. */
	| 'hidden'
	| 'blocking'

function fateOf(scenario: Scenario, c: DemoComment): Fate {
	if (c.deleted) return 'deleted'
	const blocks = scenario.blocks ?? []
	const blocked = (blocker: string | null, subject: string) =>
		blocks.some(([a, b]) => a.did === blocker && b.did === subject)
	if (blocked(logAuthor.did, c.author.did)) return 'removed'
	if (c.outsideGate === 'posted-after-change' && c.author.did !== logAuthor.did) return 'removed'
	if (viewerDid && blocked(viewerDid, c.author.did)) return 'blocking'
	if (viewerDid && blocked(c.author.did, viewerDid)) return 'blocked-by'
	if (c.hidden && !isLogAuthor && c.author.did !== viewerDid) return 'hidden'
	return 'shown'
}

/** “replying to …” when there's no comment to link to. */
const GONE: Record<Exclude<Fate, 'shown' | 'hidden'>, string> = {
	deleted: 'a deleted comment',
	removed: 'a removed comment',
	blocking: 'a blocked user',
	// Says nothing about the block to the person blocked.
	'blocked-by': 'a comment',
}

const PLACEHOLDER = {
	hidden: 'The author has removed this comment.',
	blocking: 'You have blocked this user.',
} as const

type Row =
	| { kind: 'comment'; comment: DemoComment; hidden: boolean; replyingTo: ReplyContext | null }
	/** The log author removed it: name and time stay, the text doesn't. */
	| { kind: 'removed'; comment: DemoComment; replyingTo: ReplyContext | null }
	| { kind: 'blocked'; comment: DemoComment }

/** Proposed-column ids, so links don't jump to the same comment in Today. */
function proposedId(commentUri: string): string {
	return `proposed-${commentAnchor(commentUri)}`
}

/** The decided rules, as a flat list of rows for the current viewer. */
function proposedView(scenario: Scenario): Row[] {
	const byUri = new Map(scenario.comments.map((c) => [c.uri, c]))

	function replyingTo(c: DemoComment): ReplyContext | null {
		if (!c.parent) return null
		const parent = byUri.get(c.parent)
		if (!parent) return { kind: 'gone', text: GONE.deleted }
		const fate = fateOf(scenario, parent)
		return fate === 'shown' || fate === 'hidden'
			? { kind: 'comment', name: nameOf(parent.author), href: `#${proposedId(parent.uri)}` }
			: { kind: 'gone', text: GONE[fate] }
	}

	return scenario.comments.toSorted(byTime).flatMap((c): Row[] => {
		switch (fateOf(scenario, c)) {
			case 'deleted':
			case 'removed':
			case 'blocked-by':
				return []
			case 'hidden':
				return [{ kind: 'removed', comment: c, replyingTo: replyingTo(c) }]
			case 'blocking':
				return [{ kind: 'blocked', comment: c }]
			case 'shown':
				// The commenter sees their hidden comment as normal; only the log author sees the flag.
				return [
					{
						kind: 'comment',
						comment: c,
						hidden: Boolean(c.hidden) && isLogAuthor,
						replyingTo: replyingTo(c),
					},
				]
		}
	})
}

function toggleLike(scenario: Scenario, c: DemoComment, liked: boolean) {
	if (!viewerDid) return
	const others = (c.likedBy ?? []).filter((did) => did !== viewerDid)
	update(scenario, c.uri, { likedBy: liked ? [...others, viewerDid] : others })
}

/** Replies follow the reply gate: someone it now leaves out can't reply either. */
function mayReply(scenario: Scenario): boolean {
	if (!viewerDid) return false
	return !scenario.comments.some((c) => c.author.did === viewerDid && c.outsideGate)
}

function update(scenario: Scenario, commentUri: string, change: Partial<DemoComment>) {
	const comment = scenario.comments.find((c) => c.uri === commentUri)
	if (comment) Object.assign(comment, change)
}

function reset() {
	scenarios = makeScenarios()
	lastError = null
}
</script>

<svelte:head>
	<title>Comments demo — Respawn</title>
</svelte:head>

<!-- Notes mark code with backticks; odd segments are the code. -->
{#snippet prose(text: string)}
	{#each text.split('`') as part, i (i)}{#if i % 2}<code>{part}</code>{:else}{part}{/if}{/each}
{/snippet}

<!-- Today: what the log page passes now. -->
{#snippet item(scenario: Scenario, comment: HydratedComment)}
	<CommentItem
		{comment}
		byLogAuthor={comment.author.did === logAuthor.did}
		canDelete={viewerDid !== null && comment.author.did === viewerDid}
		canHide={isLogAuthor}
		onremove={(removed) => update(scenario, removed, { deleted: true })}
		onrestore={(c) => update(scenario, c.uri, { deleted: false })}
		onhiddenchange={(changed, hidden) => update(scenario, changed, { hidden })}
		onerror={(message) => (lastError = message)}
	/>
{/snippet}

{#snippet proposedRow(scenario: Scenario, row: Row)}
	{@const c = row.comment}
	{#if row.kind === 'blocked'}
		<li class="blocked">{PLACEHOLDER.blocking}</li>
	{:else if row.kind === 'removed'}
		<CommentItem
			comment={hydrated(c, false)}
			id={proposedId(c.uri)}
			byLogAuthor={c.author.did === logAuthor.did}
			replyingTo={row.replyingTo}
			notice={PLACEHOLDER.hidden}
		/>
	{:else}
		{@const own = viewerDid !== null && c.author.did === viewerDid}
		{@const likedBy = c.likedBy ?? []}
		<CommentItem
			comment={hydrated(c, row.hidden)}
			id={proposedId(c.uri)}
			byLogAuthor={c.author.did === logAuthor.did}
			replyingTo={row.replyingTo}
			editedAt={c.editedAt}
			like={viewerDid
				? {
						liked: likedBy.includes(viewerDid),
						count: own ? (c.likes ?? 0) + likedBy.length : undefined,
						onchange: (liked) => toggleLike(scenario, c, liked),
					}
				: null}
			onreply={mayReply(scenario) ? () => {} : undefined}
			canEdit={own && !c.hidden}
			onedited={(edit) => update(scenario, edit.uri, { text: edit.text, editedAt: edit.updatedAt })}
			canDelete={own}
			canHide={isLogAuthor}
			onremove={(removed) => update(scenario, removed, { deleted: true })}
			onrestore={(restored) => update(scenario, restored.uri, { deleted: false })}
			onhiddenchange={(changed, hidden) => update(scenario, changed, { hidden })}
			onerror={(message) => (lastError = message)}
		/>
	{/if}
{/snippet}

<article class="page">
	<header class="intro">
		<h1 class="heading">Comments</h1>
		<p class="copy secondary">
			Comment states on one log by {nameOf(logAuthor)}. <strong>Today</strong> is the real
			<code>CommentItem</code> list under today’s appview rules. <strong>Proposed</strong> applies the
			decided rules through the same component: replies, tags, Like, and Reply render, but Reply and the
			states behind them aren’t built yet. Like, Remove, and Delete work here (nothing is written), so
			you can watch a state turn into another. These rules carry over to comments on lists.
		</p>
		<nav class="toc">
			<a href="#rules">Rules</a>
			{#each scenarios as scenario (scenario.id)}
				<a href="#{scenario.id}">{scenario.title}</a>
			{/each}
		</nav>
	</header>

	<section class="panel">
		<fieldset class="roles">
			<legend class="label">View as</legend>
			{#each roles as role (role.id)}
				<label class="role">
					<input type="radio" name="role" value={role.id} bind:group={roleId} />
					{role.label}
				</label>
			{/each}
		</fieldset>
		<button class="reset" type="button" onclick={reset}>Reset all</button>
		{#if lastError}<p class="error" role="alert">{lastError}</p>{/if}
	</section>

	<section class="demo" id="rules">
		<h2 class="label">Rules</h2>
		<div class="todo copy sm">
			<h3>Still open</h3>
			<ul>
				<li>
					Can someone the log author blocked see the log at all? On Bluesky, a signed-in account
					can’t see posts by someone who blocked it; signed out, it can, because the records are
					public. Applies to the whole log page, not just comments.
				</li>
			</ul>
			<h3>Lexicons</h3>
			<ul>
				<li>Optional <code>updatedAt</code> on the comment record, set by our edit.</li>
				<li>
					Optional: raise <code>hiddenComments</code> from 50 to 300. 50 is our own choice;
					Bluesky’s
					<code>threadgate.hiddenReplies</code> allows 300.
				</li>
				<li>
					<code>allowUpdatedAt</code> (or similar) on the replygate, so tightening the gate can be told
					apart from hiding a comment.
				</li>
			</ul>
			<h3>Appview</h3>
			<ul>
				<li>
					A <code>viewer</code> param on <code>getComments</code>, for hidden-comment text and
					blocks.
				</li>
				<li>Index <code>social.respawn.graph.block</code> (Respawn blocks only).</li>
				<li>
					Hidden comments returned as placeholders and counted; the log author’s blocks removed and
					not counted.
				</li>
				<li>Gate compared against index time, only for comments indexed after the change.</li>
				<li>Return the comment’s <code>updatedAt</code> for the “Edited” label.</li>
				<li>
					Comment likes (the viewer’s own, and the count for the commenter); “replied to a comment
					on”, “replied to your comment on”, and “replied to a comment on your log” activity.
				</li>
				<li>Accept list subjects, not just logs.</li>
			</ul>
			<h3>Web</h3>
			<ul>
				<li>
					<code>parent</code>, <code>facets</code>, and the edit time on
					<code>HydratedComment</code>.
				</li>
				<li>
					Reply, Like, and Edit (not on hidden comments); context line; “Edited” label; placeholder
					rows.
				</li>
				<li>Reply and like actions refuse hidden comments, blocked people, and the reply gate.</li>
				<li>Match replies and likes by URI: edits change the CID.</li>
				<li>Block button on profiles.</li>
			</ul>
		</div>
	</section>

	{#each scenarios as scenario (scenario.id)}
		<section class="demo" id={scenario.id}>
			<h2 class="label">{scenario.title}</h2>
			<p class="copy sm">{@render prose(scenario.rule)}</p>
			<p class="copy sm secondary"><strong>Today:</strong> {@render prose(scenario.today)}</p>
			{#if scenario.needs.length}
				<ul class="needs copy sm">
					{#each scenario.needs as need (need)}<li>{@render prose(need)}</li>{/each}
				</ul>
			{/if}
			<div class="columns">
				<div class="frame">
					<h3 class="column-label">Today · count {todayCount(scenario)}</h3>
					{#if todayView(scenario).length}
						<ol class="comment-list">
							{#each todayView(scenario) as comment (comment.uri)}
								{@render item(scenario, comment)}
							{/each}
						</ol>
					{:else}
						<p class="copy sm secondary">No comments.</p>
					{/if}
				</div>
				<div class="frame">
					<h3 class="column-label">Proposed · count {proposedCount(scenario)}</h3>
					{#if proposedView(scenario).length}
						<ol class="comment-list">
							{#each proposedView(scenario) as row (row.comment.uri)}
								{@render proposedRow(scenario, row)}
							{/each}
						</ol>
					{:else}
						<p class="copy sm secondary">No comments.</p>
					{/if}
				</div>
			</div>
		</section>
	{/each}
</article>

<style>
.intro,
.demo {
	display: grid;
	gap: 12px;
}

.demo {
	scroll-margin-block-start: 24px;
}

.toc {
	display: flex;
	flex-wrap: wrap;
	gap: 8px 16px;
	font-size: 0.8125rem;

	a {
		color: var(--color-grey-300);

		&:hover {
			color: var(--color-grey-100);
		}
	}
}

.panel {
	display: flex;
	flex-wrap: wrap;
	gap: 12px 24px;
	align-items: center;
	padding: 12px;
	background-color: var(--color-grey-800);
	border-radius: 8px;

	@supports (corner-shape: squircle) {
		border-radius: 16px;
		corner-shape: var(--corner-shape);
	}
}

.roles {
	display: flex;
	flex-wrap: wrap;
	gap: 8px 16px;
	align-items: center;
	padding: 0;
	margin: 0;
	border: none;

	legend {
		float: inline-start;
		margin-inline-end: 8px;
	}
}

.role {
	display: inline-flex;
	gap: 6px;
	align-items: center;
	font-size: 0.875rem;
	color: var(--color-grey-200);
}

.reset {
	padding: 0;
	font: inherit;
	font-size: 0.8125rem;
	color: var(--color-grey-400);
	cursor: pointer;
	background: none;
	border: none;

	&:hover {
		color: var(--color-grey-100);
	}
}

.error {
	font-size: 0.8125rem;
	color: var(--color-critical);
}

.todo {
	display: grid;
	gap: 8px;

	h3 {
		margin-block-start: 8px;
		font-size: 0.8125rem;
		color: var(--color-grey-300);
	}
}

.todo ul,
.needs {
	display: grid;
	gap: 4px;
	padding-inline-start: 1.25rem;
	margin: 0;
	color: var(--color-grey-300);
}

.columns {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: 16px;
	align-items: start;

	@media (width < 760px) {
		grid-template-columns: 1fr;
	}
}

.frame {
	display: grid;
	gap: 16px;
	min-inline-size: 0;
	padding: 16px;
	border: 1px solid var(--color-grey-700);
	border-radius: 8px;

	@supports (corner-shape: squircle) {
		border-radius: 16px;
		corner-shape: var(--corner-shape);
	}
}

.column-label {
	font-family: var(--font-mono, ui-monospace, monospace);
	font-size: 0.75rem;
	font-weight: normal;
	color: var(--color-grey-500);
}

.comment-list {
	display: flex;
	flex-direction: column;
	gap: 24px;
	padding: 0;
	margin: 0;
	list-style: none;
}

.blocked {
	padding-inline-start: calc(1.25rem + 8px);
	font-size: 0.875rem;
	font-style: italic;
	color: var(--color-grey-400);
}

code {
	font-size: 0.875em;
	color: var(--color-grey-100);
}
</style>
