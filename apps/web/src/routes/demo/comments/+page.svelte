<script lang="ts">
import CommentItem from '$lib/components/comment-item.svelte'
import type { HydratedComment } from '$lib/server/comments'
import type { FeedActor } from '$lib/server/feed'

const MINUTE = 60_000
/** Fixture times count up from here, so oldest-first order matches the fixtures. */
const START = Date.now() - 3 * 24 * 60 * MINUTE

/** Indent replies this many levels, then list deeper ones flat under the last. */
const MAX_DEPTH = 3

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
	/** The replygate's `allow` rules (changed after posting) leave this commenter out. */
	disallowed?: boolean
}

interface Scenario {
	id: string
	title: string
	/** What the code does with this today. */
	today: string
	/** What it would take to handle it. Empty when today is fine. */
	needs: string[]
	/** Show the threaded mock next to today's list. */
	threaded: boolean
	comments: DemoComment[]
	/** `social.respawn.graph.block` records: [blocker, blocked]. */
	blocks?: Array<[blocker: FeedActor, blocked: FeedActor]>
}

/** Fixture comments for one scenario; `n` is minutes after START, and the uri key. */
function fixtures(
	scenario: string,
	rows: Array<[n: number, author: FeedActor, text: string, extra?: Partial<DemoComment>]>,
): DemoComment[] {
	return rows.map(([n, author, text, extra]) => ({
		uri: uri(scenario, author, n),
		author,
		text,
		createdAt: new Date(START + n * 17 * MINUTE).toISOString(),
		...extra,
	}))
}

function uri(scenario: string, author: FeedActor, n: number): string {
	return `at://${author.did}/social.respawn.feed.comment/${scenario}-${n}`
}

function makeScenarios(): Scenario[] {
	return [
		{
			id: 'flat',
			title: 'Flat comments',
			today:
				'Works. Oldest first; the commenter gets Delete, the log author gets Hide on every comment.',
			needs: [
				'The log author’s own comments look like anyone else’s; an “Author” badge would help.',
			],
			threaded: true,
			comments: fixtures('flat', [
				[1, sam, 'The second act is where it really clicked for me.'],
				[2, jordan, 'Same, I almost bounced off the first few hours.'],
				[3, alex, 'Glad I stuck with it too.'],
			]),
		},
		{
			id: 'replies',
			title: 'Nested replies',
			today:
				'No way to reply: the comment form never sends `parent`, and `HydratedComment` drops it even though the appview returns the whole record. Were replies written by another client, they’d render flat, interleaved by time, with nothing saying what they answer.',
			needs: [
				'Keep `parent` (uri + cid) on `HydratedComment`, and build the tree on the page.',
				'Reply button + form that posts a `parent` strongRef; the action should check the parent is on the same subject.',
				'Pagination is a flat oldest-first cursor, so a page can split a thread. Page by top-level comment and fetch replies with it, or load all and page client-side.',
				'Optimistic insert needs to place a new reply under its parent, not at the end.',
				'Activity: a reply should reach the parent commenter (“replied to your comment”), not just the log author.',
				'Count: does “Comments · N” include replies? (It does today, implicitly.)',
			],
			threaded: true,
			comments: fixtures('replies', [
				[1, sam, 'Did anyone else get stuck on the observatory puzzle?'],
				[2, jordan, 'Yes! Try going back after the next loop.', { parent: uri('replies', sam, 1) }],
				[3, riley, 'Loved the soundtrack on this one.'],
				[4, sam, 'Oh that worked, thank you.', { parent: uri('replies', jordan, 2) }],
				[5, alex, 'That puzzle took me ages too.', { parent: uri('replies', sam, 1) }],
				[6, jordan, 'Agreed, the banjo track especially.', { parent: uri('replies', riley, 3) }],
			]),
		},
		{
			id: 'deep',
			title: 'Deep thread',
			today: 'Flat, so depth never comes up — but the back-and-forth reads as unrelated comments.',
			needs: [
				`Pick a depth cap. The mock indents ${MAX_DEPTH} levels, then lists deeper replies flat with a “Replying to” line.`,
				'Mobile width: each indent costs ~36px; three levels is about the limit at 375px.',
			],
			threaded: true,
			comments: fixtures(
				'deep',
				[sam, jordan, sam, jordan, sam, jordan].map(
					(who, i): Parameters<typeof fixtures>[1][number] => [
						i + 1,
						who,
						[
							'The ending was perfect.',
							'Perfect? It left so much unanswered.',
							'That’s what made it perfect.',
							'I can see that, but I wanted more on the Nomai.',
							'Fair. Have you played the DLC?',
							'Not yet — no spoilers!',
						][i],
						i ? { parent: uri('deep', i % 2 ? sam : jordan, i) } : {},
					],
				),
			),
		},
		{
			id: 'deleted-with-replies',
			title: 'Deleted by the commenter, with replies',
			today:
				'The record is gone from the commenter’s repo, so the appview drops it. Its replies stay, now answering a comment nobody can see.',
			needs: [
				'The appview only has rows for live records, so a tombstone has to come from the replies’ dangling `parent` refs: emit a placeholder view for any parent uri that’s missing.',
				'Lexicon: a `deletedComment` view (uri only) in `getComments` output.',
				'Tombstones don’t count toward “Comments · N”, and can’t be hidden or deleted.',
				'Delete confirm could warn “Replies will stay” when there are any.',
			],
			threaded: true,
			comments: fixtures('deleted-with-replies', [
				[1, sam, 'Hot take: the DLC is better than the base game.', { deleted: true }],
				[
					2,
					jordan,
					'Strongly disagree, but I see why.',
					{ parent: uri('deleted-with-replies', sam, 1) },
				],
				[3, alex, 'I’m with Sam here.', { parent: uri('deleted-with-replies', sam, 1) }],
				[4, riley, 'Unrelated, but what platform did you play on?'],
			]),
		},
		{
			id: 'deleted-leaf',
			title: 'Deleted by the commenter, no replies',
			today: 'Works: it’s gone for everyone, with no trace. Try deleting one as Sam or Jordan.',
			needs: [],
			threaded: false,
			comments: fixtures('deleted-leaf', [
				[1, sam, 'First!', { deleted: true }],
				[2, jordan, 'Great review, thanks for writing it up.'],
				[3, sam, 'Sorry, posted too soon — great review.'],
			]),
		},
		{
			id: 'hidden',
			title: 'Hidden by the log author',
			today:
				'The author sees it dimmed with “Hidden” and Unhide; everyone else, the commenter included, sees nothing. `count` excludes it.',
			needs: [
				'The commenter can’t tell their comment was hidden. Show it to them (“Hidden by the author”)? The appview has no viewer param yet, so it can’t.',
				'Hiding stops at 50 per log (replygate cap); the error is there but nothing warns before it.',
			],
			threaded: true,
			comments: fixtures('hidden', [
				[1, sam, 'Nice review.'],
				[2, jordan, 'This game is overrated and so is your review.', { hidden: true }],
				[3, riley, 'Adding this to my backlog.'],
			]),
		},
		{
			id: 'hidden-with-replies',
			title: 'Hidden by the log author, with replies',
			today:
				'Hiding is per-uri, so the replies stay visible to everyone else, answering a comment they can’t see.',
			needs: [
				'Decide: tombstone (“Hidden by the author”) and keep replies — as mocked — or hide the whole branch.',
				'Hiding the branch implicitly keeps the 50-uri cap from filling up with replies.',
				'Either way the appview needs the tree to apply it: `hidden` today is checked per comment.',
			],
			threaded: true,
			comments: fixtures('hidden-with-replies', [
				[1, jordan, 'Spoiler: the ending is all a dream.', { hidden: true }],
				[2, sam, 'Wow, thanks for ruining it.', { parent: uri('hidden-with-replies', jordan, 1) }],
				[3, riley, 'Please mark spoilers!', { parent: uri('hidden-with-replies', jordan, 1) }],
				[4, sam, 'Anyway, great review Alex.'],
			]),
		},
		{
			id: 'hidden-reply',
			title: 'Hidden reply',
			today: 'Today it’s just one hidden comment among the rest.',
			needs: ['Nothing beyond threading — the parent stays, the hidden reply drops out.'],
			threaded: true,
			comments: fixtures('hidden-reply', [
				[1, sam, 'What difficulty did you play on?'],
				[
					2,
					jordan,
					'Only babies play on easy.',
					{ parent: uri('hidden-reply', sam, 1), hidden: true },
				],
				[3, alex, 'Normal! It felt right.', { parent: uri('hidden-reply', sam, 1) }],
			]),
		},
		{
			id: 'disallowed',
			title: 'Commenter no longer allowed',
			today:
				'Alex switched comments to followers-only after Jordan (not a follower) commented. The rules apply on read, so Jordan’s comment vanishes for everyone — Jordan and Alex included — with no explanation, and Sam’s reply to it is left hanging. Closing comments (`allow: []`) does this to every comment but the author’s.',
			needs: [
				'Decide whether a gate applies to comments already posted. If it shouldn’t, the appview needs to compare each comment’s `createdAt` with the replygate’s.',
				'If it should: the author probably wants to see what got cut (with a label), and the commenter should see their own.',
				'Same tombstone question as hiding, for replies to a cut comment.',
			],
			threaded: true,
			comments: fixtures('disallowed', [
				[1, sam, 'Can’t wait to try this.'],
				[2, jordan, 'Is it worth full price?', { disallowed: true }],
				[3, sam, 'Wait for a sale, honestly.', { parent: uri('disallowed', jordan, 2) }],
			]),
		},
		{
			id: 'blocked',
			title: 'Blocked commenter',
			today:
				'Blocks do nothing yet. The block lexicon and `block()` / `findBlock()` in `graph.ts` exist, but nothing calls them, the appview doesn’t index blocks, and every viewer sees every comment. Here Sam has blocked Jordan, and Alex (the log author) has blocked Riley; both blocks came after these comments were posted. View as Sam, Jordan, or Alex to see each side.',
			needs: [
				'A way to block: `block()` / `findBlock()` are unused; no profile menu or button calls them.',
				'Appview: index `social.respawn.graph.block`, and take a `viewer` param so `getComments` can drop comments between the viewer and anyone they block or who blocks them (mutual, like Bluesky).',
				'Decide whether Bluesky blocks (`app.bsky.graph.block`) count too; that’s where most people’s block lists already live.',
				'Placeholders: the mock shows “someone you blocked” to the blocker and a neutral “Comment unavailable” to the blocked person. Should it name the person, or say it’s a block at all?',
				'Log author blocks a commenter: is that per-viewer only (as mocked), or does it also stop them commenting and hide their comments for everyone, like the replygate?',
				'Count becomes per-viewer, or stays global and disagrees with the list.',
				'Activity feed: drop comment, like, and follow rows involving blocked accounts.',
			],
			threaded: true,
			blocks: [
				[sam, jordan],
				[alex, riley],
			],
			comments: fixtures('blocked', [
				[1, jordan, 'Honestly this review misses the point.'],
				[2, sam, 'I don’t think it does.', { parent: uri('blocked', jordan, 1) }],
				[3, riley, 'Agreed with Jordan.', { parent: uri('blocked', jordan, 1) }],
				[4, jordan, 'Also the soundtrack is overrated.'],
				[5, sam, 'Loved the review, Alex.'],
				[6, jordan, 'Of course you did.', { parent: uri('blocked', sam, 5) }],
				[7, riley, 'Great write-up!'],
				[8, alex, 'Thanks!', { parent: uri('blocked', riley, 7) }],
			]),
		},
		{
			id: 'content',
			title: 'Authors and content',
			today:
				'Name falls back to handle, then DID. Text keeps line breaks and wraps long words. Mentions and links render as plain text: comments carry `facets` but `HydratedComment` drops them and the box is a plain textarea.',
			needs: [
				'Rich text for comments: mentions and links (facets), probably through RichText.',
				'A commenter whose account is gone or deactivated: the record lingers until the appview hears about it; decide whether to show it.',
			],
			threaded: false,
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
				[
					7,
					riley,
					'I bounced off it twice before it clicked, and the moment it did I could not put it down — the way every run feeds the story is something I have not seen anywhere else. I keep thinking about the ending weeks later, and I already want to start over, which almost never happens to me with a game this long. Thanks for writing this up; it put words to a lot of what I felt.',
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

function hydrated(comment: DemoComment): HydratedComment {
	return {
		uri: comment.uri,
		cid: 'demo',
		author: comment.author,
		text: comment.text,
		createdAt: comment.createdAt,
		hidden: Boolean(comment.hidden),
	}
}

/** Today's rules (`getComments.lua`): flat, oldest first, hidden only for the log author. */
function todayView(comments: DemoComment[]): HydratedComment[] {
	return comments
		.filter((c) => !c.deleted && !c.disallowed && (!c.hidden || isLogAuthor))
		.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
		.map(hydrated)
}

/** Whether the viewer blocks `did` or is blocked by them. Signed out, nothing is blocked. */
function blockBetween(scenario: Scenario, did: string): 'blocking' | 'blockedBy' | null {
	if (!viewerDid || did === viewerDid) return null
	for (const [blocker, blocked] of scenario.blocks ?? []) {
		if (blocker.did === viewerDid && blocked.did === did) return 'blocking'
		if (blocked.did === viewerDid && blocker.did === did) return 'blockedBy'
	}
	return null
}

type Shown =
	| { kind: 'comment'; comment: HydratedComment; badges: string[] }
	| { kind: 'tombstone'; label: string }

interface TreeNode {
	uri: string
	shown: Shown
	/** Set when the depth cap lifted this reply out of its parent's indent. */
	replyingTo: string | null
	children: TreeNode[]
}

/**
 * A proposal, not a spec: comments nest under their parents; one that's gone
 * (deleted, hidden, cut by the gate) leaves a tombstone if anything visible
 * replies to it, and disappears otherwise.
 */
function threadedView(scenario: Scenario): TreeNode[] {
	const sorted = scenario.comments.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
	const byParent = new Map<string | undefined, DemoComment[]>()
	for (const c of sorted) byParent.set(c.parent, [...(byParent.get(c.parent) ?? []), c])

	function build(c: DemoComment): TreeNode | null {
		const children = (byParent.get(c.uri) ?? []).map(build).filter((n) => n !== null)
		const own = c.author.did === viewerDid
		const block = blockBetween(scenario, c.author.did)
		let shown: Shown | null
		if (c.deleted) {
			shown = { kind: 'tombstone', label: 'Comment deleted' }
		} else if (block) {
			shown = {
				kind: 'tombstone',
				label: block === 'blocking' ? 'Comment from someone you blocked' : 'Comment unavailable',
			}
		} else if (c.hidden && !isLogAuthor) {
			shown = own
				? { kind: 'comment', comment: hydrated(c), badges: ['Hidden by the author'] }
				: { kind: 'tombstone', label: 'Hidden by the author' }
		} else if (c.disallowed && !own && !isLogAuthor) {
			shown = { kind: 'tombstone', label: 'Not shown' }
		} else {
			const badges: string[] = []
			if (c.author.did === logAuthor.did) badges.push('Author')
			if (c.disallowed) badges.push(own ? 'Only you can see this' : 'Outside your comment rules')
			shown = { kind: 'comment', comment: hydrated(c), badges }
		}
		if (shown.kind === 'tombstone' && !children.length) return null
		return { uri: c.uri, shown, replyingTo: null, children }
	}

	return capDepth((byParent.get(undefined) ?? []).map(build).filter((n) => n !== null))
}

function shownName(node: TreeNode): string {
	return node.shown.kind === 'comment' ? nameOf(node.shown.comment.author) : 'a removed comment'
}

function capDepth(nodes: TreeNode[], depth = 1): TreeNode[] {
	if (depth < MAX_DEPTH) {
		return nodes.map((n) => ({ ...n, children: capDepth(n.children, depth + 1) }))
	}
	return nodes.flatMap((n) => [
		{ ...n, children: [] },
		...capDepth(
			n.children.map((child) => ({ ...child, replyingTo: shownName(n) })),
			depth,
		),
	])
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

{#snippet item(scenario: Scenario, comment: HydratedComment)}
	<CommentItem
		{comment}
		canDelete={viewerDid !== null && comment.author.did === viewerDid}
		canHide={isLogAuthor}
		onremove={(removed) => update(scenario, removed, { deleted: true })}
		onrestore={(c) => update(scenario, c.uri, { deleted: false })}
		onhiddenchange={(changed, hidden) => update(scenario, changed, { hidden })}
		onerror={(message) => (lastError = message)}
	/>
{/snippet}

{#snippet thread(scenario: Scenario, nodes: TreeNode[])}
	{#each nodes as node (node.uri)}
		<li class="node">
			{#if node.replyingTo}
				<p class="mock-note">↳ Replying to {node.replyingTo}</p>
			{/if}
			{#if node.shown.kind === 'tombstone'}
				<p class="tombstone">{node.shown.label}</p>
			{:else}
				{#if node.shown.badges.length}
					<p class="badges">
						{#each node.shown.badges as badge (badge)}<span class="badge">{badge}</span>{/each}
					</p>
				{/if}
				<ol class="comment-list">{@render item(scenario, node.shown.comment)}</ol>
			{/if}
			{#if node.children.length}
				<ol class="comment-list replies">{@render thread(scenario, node.children)}</ol>
			{/if}
		</li>
	{/each}
{/snippet}

<article class="page">
	<header class="intro">
		<h1 class="heading">Comments</h1>
		<p class="copy secondary">
			Comment states on one log by {nameOf(logAuthor)}. <strong>Today</strong> is the real
			<code>CommentItem</code> list under today’s appview rules. <strong>Threaded</strong> is a mock of
			one way to handle each state — dashed outlines mark UI that doesn’t exist yet. Hide and Delete work
			here (nothing is written), so you can watch a state turn into another.
		</p>
		<nav class="toc">
			<a href="#todo">What needs doing</a>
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

	<section class="demo" id="todo">
		<h2 class="label">What needs doing</h2>
		<div class="todo copy sm">
			<h3>Product decisions</h3>
			<ul>
				<li>Hidden comment with replies: tombstone and keep replies, or hide the branch?</li>
				<li>Does a stricter replygate (or closing comments) apply to comments already posted?</li>
				<li>Does the commenter see their own hidden or cut comment, and is it labelled?</li>
				<li>Reply depth cap, and whether the count includes replies.</li>
				<li>
					Blocks: mutual or one-way, Bluesky blocks too, and does the log author’s block act like
					the replygate?
				</li>
			</ul>
			<h3>Appview (<code>getComments.lua</code>)</h3>
			<ul>
				<li>Tombstones for missing parents that still have visible replies.</li>
				<li>Thread-aware visibility and pagination (page by top-level comment).</li>
				<li>A <code>viewer</code> param, for anything shown only to the commenter.</li>
				<li>
					Index <code>social.respawn.graph.block</code>; filter comments by blocks with that
					<code>viewer</code>.
				</li>
			</ul>
			<h3>Web</h3>
			<ul>
				<li><code>parent</code> and <code>facets</code> on <code>HydratedComment</code>.</li>
				<li>Reply button and form; the comment action takes and checks a <code>parent</code>.</li>
				<li>
					Tree rendering, tombstones, “Author” badge, “Replying to” past the cap, rich text in
					comments.
				</li>
				<li>“Replied to your comment” activity for the parent commenter.</li>
				<li>Block button (profile) wired to the unused <code>block()</code> helper.</li>
			</ul>
		</div>
	</section>

	{#each scenarios as scenario (scenario.id)}
		<section class="demo" id={scenario.id}>
			<h2 class="label">{scenario.title}</h2>
			<p class="copy sm secondary">{@render prose(scenario.today)}</p>
			{#if scenario.needs.length}
				<ul class="needs copy sm">
					{#each scenario.needs as need (need)}<li>{@render prose(need)}</li>{/each}
				</ul>
			{/if}
			<div class={{ columns: true, single: !scenario.threaded }}>
				<div class="frame">
					<h3 class="column-label">Today</h3>
					{#if todayView(scenario.comments).length}
						<ol class="comment-list">
							{#each todayView(scenario.comments) as comment (comment.uri)}
								{@render item(scenario, comment)}
							{/each}
						</ol>
					{:else}
						<p class="copy sm secondary">No comments.</p>
					{/if}
				</div>
				{#if scenario.threaded}
					<div class="frame mock">
						<h3 class="column-label">Threaded (mock)</h3>
						{#if threadedView(scenario).length}
							<ol class="comment-list">
								{@render thread(scenario, threadedView(scenario))}
							</ol>
						{:else}
							<p class="copy sm secondary">No comments.</p>
						{/if}
					</div>
				{/if}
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

	&.single {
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

.node {
	display: grid;
	gap: 8px;
}

/* Lines up with the parent's text: avatar (1.5rem) + gap (12px). */
.replies {
	padding-block-start: 16px;
	padding-inline-start: calc(1.5rem + 12px);
	margin-inline-start: 0.75rem;
	border-inline-start: 1px dashed var(--color-grey-600);
}

.tombstone,
.badge,
.mock-note {
	font-size: 0.75rem;
	color: var(--color-grey-400);
	border: 1px dashed var(--color-grey-500);
	border-radius: 4px;
}

.tombstone {
	padding: 8px 12px;
	font-style: italic;
}

.badges {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
	padding-inline-start: calc(1.5rem + 12px);
}

.badge,
.mock-note {
	justify-self: start;
	padding: 2px 6px;
}

code {
	font-size: 0.875em;
	color: var(--color-grey-100);
}
</style>
