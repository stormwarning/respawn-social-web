<script lang="ts">
import { enhance } from '$app/forms'
import AvatarImage from '$lib/components/avatar-image.svelte'
import { Icon } from '@respawn-social/icons'
import type { ActionData, PageData } from './$types'
import SectionHeading from '$lib/components/section-heading.svelte'
import CommentItem from '$lib/components/comment-item.svelte'
import type { CommentList, HydratedComment } from '$lib/server/comments'
import CoverImage from '$lib/components/cover-image.svelte'
import GameActions from '$lib/components/game-actions.svelte'
import LikeButton from '$lib/components/like-button.svelte'
import RichText from '$lib/components/rich-text.svelte'
import GrainCard from '$lib/components/grain-card.svelte'
import RatingStars from '$lib/components/rating-stars.svelte'
import { replyContext } from '$lib/comment-context'
import { activityVerb } from '$lib/log-form'
import { viewerState } from '$lib/viewer-state.svelte'

let { data, form }: { data: PageData; form: ActionData } = $props()

// Overridden by the like action; resets when navigating between logs (the
// component instance is reused).
let liked = $derived(data.viewerLiked)
let likeForm = $state<HTMLFormElement>()
/** Bumped per like submission, so only the latest response can revert the button. */
let likeSeq = 0
// Comments start from the load and change optimistically from here; navigating
// to another log resets them.
let comments = $derived(data.comments.comments)
let commentCount = $derived(data.comments.count)
let commentsCursor = $derived(data.comments.cursor)
/** Delete, hide, and load-more failures; the comment box shows its own. */
let commentsError = $state<string | null>(null)
let commentsByUri = $derived(new Map(comments.map((c) => [c.uri, c])))
/** The comment the box is replying to; navigating to another log clears it. */
let replyTo = $derived.by((): HydratedComment | null => {
	void data.logUri
	return null
})
let commentBox = $state<HTMLTextAreaElement>()

function startReply(comment: HydratedComment) {
	replyTo = comment
	commentBox?.focus()
	commentBox?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

function applyEdit(edit: { uri: string; cid?: string; text: string; updatedAt: string }) {
	comments = comments.map((c) =>
		c.uri === edit.uri
			? { ...c, text: edit.text, updatedAt: edit.updatedAt, cid: edit.cid ?? c.cid }
			: c,
	)
}

function removeComment(uri: string) {
	const removed = comments.find((c) => c.uri === uri)
	comments = comments.filter((c) => c.uri !== uri)
	if (removed && !removed.hidden) commentCount -= 1
}

function restoreComment(comment: HydratedComment) {
	comments = [...comments, comment].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
	if (!comment.hidden) commentCount += 1
}

function setHidden(uri: string, hidden: boolean) {
	comments = comments.map((c) => (c.uri === uri ? { ...c, hidden } : c))
	commentCount += hidden ? -1 : 1
}

/** The log whose spoilers were revealed, so navigating to another hides them again. */
let revealedUri = $state<string | null>(null)

// `datePlayed` is midnight UTC for the chosen day, so format it in UTC too —
// and with a fixed locale, so server and client render the same string.
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' })

let log = $derived(data.log)
let date = $derived(log.datePlayed ?? log.createdAt)
let edition = $derived([log.edition, ...(log.dlc ?? [])].filter(Boolean).join(', '))
// Author-supplied, so only ever an http(s) link.
let externalUrl = $derived(
	/^https?:\/\//i.test(log.review?.external?.uri ?? '') ? log.review?.external?.uri : null,
)

// Whole-review spoilers stay hidden unless the viewer wrote it or has completed the game.
let hideReview = $derived(
	Boolean(log.review?.containsSpoilers) &&
		revealedUri !== data.logUri &&
		!data.isSelf &&
		viewerState.game(log.game.igdbId).played !== 'completed',
)
</script>

<svelte:head>
	<title>{log.game.title} · log by @{data.displayName} · Respawn Social</title>
</svelte:head>

<article class="page">
	<div class="container">
		<div class="content">
			<div class="main-content">
				<section class="log">
					<header>
						<p class="person">
							<a class="profile-link" href="/{data.handle}/"
								><span class="avatar"><AvatarImage image={data.avatarUrl} /></span>
								<span>{data.displayName}</span></a
							> <span>{activityVerb(log)}</span>
						</p>
						<div class="title">
							<h1><a href="/game/{log.game.slug}/">{log.game.title}</a></h1>
							{#if edition}<p class="subtitle">{edition}</p>{/if}
							{#if log.platform}<p class="subtitle">{log.platform}</p>{/if}
						</div>
						{#if log.rating || log.liked}
							<div class="reactions">
								{#if log.rating}
									<RatingStars value={log.rating} />
								{/if}
								{#if log.liked}
									<div class="liked" role="img" aria-label="Liked">
										<Icon name="heart-solid"></Icon>
									</div>
								{/if}
							</div>
						{/if}
						<time datetime={date}>{dateFormat.format(new Date(date))}</time>
					</header>

					{#if log.review?.text}
						<section class="review">
							{#if hideReview}
								<p class="sub">This review contains spoilers.</p>
								<button type="button" onclick={() => (revealedUri = data.logUri)}
									>Show review</button
								>
							{:else}
								<RichText value={log.review} />
							{/if}
							{#if externalUrl}
								<p>
									<a href={externalUrl} rel="nofollow ugc noopener noreferrer" target="_blank"
										>Read the full review</a
									>
								</p>
							{/if}
						</section>
					{/if}

					<!-- Photos can spoil as much as text, so a hidden review hides them too. -->
					{#if data.photos.length && !hideReview}
						<section class="photos">
							<GrainCard photos={data.photos} />
						</section>
					{/if}

					{#if data.isLoggedIn && data.interactive}
						<form
							bind:this={likeForm}
							method="POST"
							action="?/like"
							use:enhance={({ formData }) => {
								const wanted = liked
								const seq = ++likeSeq
								formData.set('liked', String(wanted))
								// No `update()`: it would put a like failure into `form`, where the
								// comment box would show it as its own error.
								return ({ result }) => {
									// A later tap has superseded this one; its own result decides.
									if (seq !== likeSeq) return
									if (result.type !== 'success') liked = !wanted
								}
							}}
						>
							<LikeButton
								size="small"
								label={liked ? 'Liked' : 'Like'}
								bind:liked
								onchange={() => likeForm?.requestSubmit()}
							/>
						</form>
					{/if}
				</section>
				<aside class="actions">
					<GameActions
						isLoggedIn={data.isLoggedIn}
						igdbId={log.game.igdbId}
						slug={log.game.slug}
						title={log.game.title}
					/>
				</aside>
			</div>

			{#if data.interactive}
				<section class="comments">
					<SectionHeading
						>Comments{#if commentCount > 0}&nbsp;· {commentCount}{/if}</SectionHeading
					>
					{#if comments.length}
						<ol class="comment-list">
							{#each comments as comment (comment.uri)}
								<CommentItem
									{comment}
									byLogAuthor={comment.author.did === data.authorDid}
									replyingTo={replyContext(comment, commentsByUri)}
									editedAt={comment.updatedAt}
									onreply={data.viewerCanComment && !comment.hidden
										? () => startReply(comment)
										: undefined}
									canEdit={comment.author.did === data.viewerDid && !comment.hidden}
									onedited={applyEdit}
									canDelete={comment.author.did === data.viewerDid}
									canHide={data.isSelf}
									onremove={removeComment}
									onrestore={restoreComment}
									onhiddenchange={setHidden}
									onerror={(message) => (commentsError = message)}
								/>
							{/each}
						</ol>
					{/if}
					{#if commentsCursor}
						<form
							method="POST"
							action="?/moreComments"
							use:enhance={() => {
								commentsError = null
								return ({ result }) => {
									const more = result.type === 'success' ? (result.data?.more as CommentList) : null
									if (more) {
										const known = new Set(comments.map((c) => c.uri))
										comments = [...comments, ...more.comments.filter((c) => !known.has(c.uri))]
										commentsCursor = more.cursor
									} else {
										commentsError = 'Could not load more comments.'
									}
								}
							}}
						>
							<input type="hidden" name="cursor" value={commentsCursor} />
							<button class="more" type="submit">Show more comments</button>
						</form>
					{/if}
					{#if commentsError}<p class="error" role="alert">{commentsError}</p>{/if}

					{#if !data.isLoggedIn}
						<p class="sub"><a href="/login/">Log in</a> to comment.</p>
					{:else if data.viewerCanComment}
						{#if data.commentsLimited && !data.isSelf}
							<p class="sub">The author has limited who can comment on this log.</p>
						{/if}
						<form
							method="POST"
							action="?/comment"
							use:enhance={() =>
								async ({ result, update }) => {
									const posted =
										result.type === 'success' ? (result.data?.commented as HydratedComment) : null
									if (posted) {
										comments = [...comments, posted]
										commentCount += 1
										replyTo = null
									}
									// Not invalidating: the appview hasn't indexed the new comment yet,
									// so a reload would drop it from the list.
									await update({ invalidateAll: false })
								}}
						>
							{#if replyTo}
								<p class="replying-to">
									Replying to {replyTo.author.displayName ??
										replyTo.author.handle ??
										replyTo.author.did}
									<button
										class="cancel-reply"
										type="button"
										aria-label="Cancel reply"
										onclick={() => (replyTo = null)}><Icon name="x" /></button
									>
								</p>
								<input type="hidden" name="parent" value={replyTo.uri} />
							{/if}
							<textarea
								bind:this={commentBox}
								name="text"
								rows="3"
								maxlength="3000"
								placeholder={replyTo ? 'Add a reply' : 'Add a comment'}
							></textarea>
							{#if form?.error}<p class="error">{form.error}</p>{/if}
							<button class="button" type="submit"><span>Comment</span></button>
						</form>
					{:else if data.commentsClosed}
						<p class="sub">The author has closed comments on this log.</p>
					{:else}
						<p class="sub">The author has limited who can comment on this log.</p>
					{/if}
				</section>
			{/if}
		</div>

		<aside class="sidebar">
			<CoverImage image={data.coverUrl} title={log.game.title} loading="eager" />
		</aside>
	</div>
</article>

<style>
.container {
	display: flex;
	gap: 16px;

	@media (width >= 632px) {
		gap: 64px;
	}
}

.content {
	display: flex;
	flex-grow: 999;
	flex-basis: 0;
	flex-direction: column;
	gap: 32px;
}

.sidebar {
	flex-grow: 1;
	flex-basis: clamp(100px, 16cqi, 160px);
}

.main-content {
	display: flex;
	flex-wrap: wrap;
	gap: 32px 24px;
}

.log {
	display: flex;
	flex-grow: 999;
	flex-basis: 0;
	flex-direction: column;
	gap: 32px;
	min-inline-size: 60%;

	/**
	 * @todo Calculate this "break" point better.
	 */
	@container (min-width: 838px) {
		order: 2;
	}
}

.actions {
	flex-grow: 1;
}

header {
	display: flex;
	flex-direction: column;
	gap: 24px;

	time {
		font-size: 0.875rem;
		color: var(--color-grey-500);
		text-box: trim-both cap alphabetic;
	}
}

.person {
	display: flex;
	gap: 0.2386em;
	font-size: 0.875rem;
	color: var(--color-grey-400);
	text-box: trim-both cap alphabetic;
	letter-spacing: 0.01em;

	span {
		text-box: trim-both cap alphabetic;
	}
}

.profile-link {
	display: inline-flex;
	gap: 0.2386em;
	color: var(--color-grey-300);
	text-decoration: none;
	text-box: trim-both cap alphabetic;

	span {
		font-weight: 600;
	}

	&:hover {
		color: var(--color-grey-100);
	}
}

.avatar {
	display: inline-flex;
	align-items: center;
	inline-size: 20px;
	block-size: 1cap;
}

.title {
	display: flex;
	flex-direction: column;
	gap: 0.75rem;

	@media (width >= 632px) {
		gap: 1rem;
	}
}

h1 {
	font-size: 1.25rem;
	color: var(--color-grey-050);
	text-box: trim-both cap alphabetic;

	@media (width >= 632px) {
		font-size: 1.5rem;
	}

	a {
		text-decoration: none;

		&:hover {
			color: var(--color-grey-200);
		}
	}
}

.subtitle {
	color: var(--color-grey-400);
	text-box: trim-both cap alphabetic;

	@media (width >= 632px) {
		font-size: 1.125rem;
	}
}

.reactions {
	display: flex;
	gap: 8px;
}

.liked {
	display: flex;
	font-size: 1.125rem;
	color: var(--color-pink-500);
}

.comments {
	display: flex;
	flex-direction: column;
	gap: 16px;
}

.comment-list {
	display: flex;
	flex-direction: column;
	gap: 24px;
	padding: 0;
	margin: 0;
	list-style: none;
}

.more {
	padding: 0;
	font: inherit;
	font-size: 0.875rem;
	color: var(--color-grey-300);
	cursor: pointer;
	background: none;
	border: none;

	&:hover {
		color: var(--color-grey-050);
	}
}

.replying-to {
	display: flex;
	gap: 4px;
	align-items: center;
	font-size: 0.875rem;
	color: var(--color-grey-300);
}

.cancel-reply {
	display: flex;
	padding: 4px;
	color: var(--color-grey-400);
	cursor: pointer;
	background: none;
	border: none;
	border-radius: 4px;

	&:hover {
		color: var(--color-grey-100);
	}

	&:focus-visible {
		outline: 2px solid var(--color-accent);
	}
}

textarea {
	inline-size: 100%;
	padding: var(--space-2) var(--space-3);
	font: inherit;
	color: var(--color-text);
	background: var(--color-surface);
	border: 1px solid var(--color-border);
	border-radius: var(--radius);
}
</style>
