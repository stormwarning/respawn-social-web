<script lang="ts" module>
/**
 * What a reply answers: a comment the viewer can see, to link to, or a short
 * reason there's nothing to link to ("a deleted comment", "a blocked user").
 */
export type ReplyContext =
	| { kind: 'comment'; name: string; href: string }
	| { kind: 'gone'; text: string }

/** The element id for a comment, so replies can link to it. */
export function commentAnchor(uri: string): string {
	return `comment-${uri.split('/').pop()}`
}
</script>

<script lang="ts">
import { enhance } from '$app/forms'
import { Icon } from '@respawn-social/icons'
import type { HydratedComment } from '$lib/server/comments'
import { relativeAge } from '$lib/relative-age'
import AvatarImage from './avatar-image.svelte'
import LikeButton from './like-button.svelte'

interface Props {
	comment: HydratedComment
	/** Overrides the element id, e.g. when the same comment renders twice on a page. */
	id?: string
	/** Written by the log's author: shows the “Author” tag. */
	byLogAuthor?: boolean
	/** Set on a reply. */
	replyingTo?: ReplyContext | null
	/** When the commenter last edited it; shows the “Edited” tag. */
	editedAt?: string | null
	/**
	 * Shown in place of the text, with no actions: e.g. “The author has removed
	 * this comment.” The name and time stay.
	 */
	notice?: string | null
	/** Shows the Like button. `count` is for the commenter only; everyone else sees “Like”. */
	like?: { liked: boolean; count?: number; onchange: (liked: boolean) => void } | null
	/** Shows the Reply button. */
	onreply?: () => void
	/** The viewer wrote it and may edit it. Leave false for a comment the log author hid. */
	canEdit?: boolean
	/** An edit was saved. */
	onedited?: (edit: { uri: string; cid?: string; text: string; updatedAt: string }) => void
	/** The viewer wrote it, so they can delete it. */
	canDelete?: boolean
	/** The viewer wrote the log, so they can remove (hide) it. */
	canHide?: boolean
	/** Optimistic: take the comment out of the list. */
	onremove?: (uri: string) => void
	/** A delete failed; put the comment back. */
	onrestore?: (comment: HydratedComment) => void
	/** Optimistic, and again with the old value if the write fails. */
	onhiddenchange?: (uri: string, hidden: boolean) => void
	/** A write failed; the page decides where to show it. */
	onerror?: (message: string) => void
}

let {
	comment,
	id,
	byLogAuthor = false,
	replyingTo = null,
	editedAt = null,
	notice = null,
	like = null,
	onreply,
	canEdit = false,
	onedited,
	canDelete = false,
	canHide = false,
	onremove,
	onrestore,
	onhiddenchange,
	onerror,
}: Props = $props()

let name = $derived(comment.author.displayName ?? comment.author.handle ?? comment.author.did)
let profileUrl = $derived(`/${comment.author.handle ?? comment.author.did}/`)
// The log author's own comment only needs Delete; removing it would just hide it from others.
let showHide = $derived(canHide && !canDelete)
let showActions = $derived(Boolean(like || onreply || canEdit || showHide || canDelete))
let editing = $state(false)
let saving = $state(false)

function focusEnd(textarea: HTMLTextAreaElement) {
	textarea.focus()
	textarea.setSelectionRange(textarea.value.length, textarea.value.length)
}

function errorFrom(result: { type: string; data?: Record<string, unknown> }, fallback: string) {
	const message = result.type === 'failure' ? result.data?.error : undefined
	return typeof message === 'string' ? message : fallback
}
</script>

<li id={id ?? commentAnchor(comment.uri)} class={{ comment: true, hidden: comment.hidden }}>
	<a class="avatar" href={profileUrl} aria-hidden="true" tabindex="-1">
		<AvatarImage image={comment.author.avatarUrl} />
	</a>
	<p class="byline">
		<a class="profile-link" href={profileUrl}>{name}</a>
		{#if byLogAuthor}<span class="tag">Author</span>{/if}
		{#if replyingTo}
			<span class="replying">
				replying to
				{#if replyingTo.kind === 'comment'}
					<a class="parent-link" href={replyingTo.href}
						>{replyingTo.name}<Icon name="arrow-turn-ccw" /></a
					>
				{:else}
					{replyingTo.text}
				{/if}
			</span>
		{/if}
	</p>
	<p class="when">
		{#if comment.hidden}<span class="tag">Removed</span>{/if}
		{#if editedAt}
			<span class="tag" title="Edited {new Date(editedAt).toLocaleString()}">Edited</span>
		{/if}
		<time datetime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString()}
			>{relativeAge(comment.createdAt)}</time
		>
	</p>
	{#if notice}
		<p class="text notice">{notice}</p>
	{:else if editing}
		<form
			class="edit"
			method="POST"
			action="?/editComment"
			use:enhance={({ formData }) => {
				saving = true
				const text = String(formData.get('text') ?? '').trim()
				return ({ result }) => {
					saving = false
					if (result.type === 'success') {
						const edited = result.data?.edited as { cid?: string; updatedAt?: string } | undefined
						onedited?.({
							uri: comment.uri,
							cid: edited?.cid,
							text,
							updatedAt: edited?.updatedAt ?? new Date().toISOString(),
						})
						editing = false
					} else {
						onerror?.(errorFrom(result, 'Could not save comment. Try again.'))
					}
				}
			}}
		>
			<input type="hidden" name="uri" value={comment.uri} />
			<textarea
				name="text"
				rows="3"
				maxlength="3000"
				aria-label="Edit comment"
				required
				onkeydown={(event) => {
					if (event.key === 'Escape') editing = false
				}}
				value={comment.text}
				{@attach focusEnd}
			></textarea>
			<div class="edit-actions">
				<button class="action" type="submit" disabled={saving}>Save</button>
				<button class="action" type="button" onclick={() => (editing = false)}>Cancel</button>
			</div>
		</form>
	{:else}
		<p class="text">{comment.text}</p>
		{#if showActions}
			<div class="actions">
				{#if like || onreply}
					<div class="group">
						{#if like}
							<LikeButton
								size="small"
								label={like.count === undefined
									? like.liked
										? 'Liked'
										: 'Like'
									: String(like.count)}
								liked={like.liked}
								onchange={like.onchange}
							/>
						{/if}
						{#if onreply}
							<button class="action" type="button" onclick={onreply}>
								<Icon name="chat-circle" />Reply
							</button>
						{/if}
					</div>
				{/if}
				{#if canEdit || showHide || canDelete}
					<div class="group">
						{#if canEdit}
							<button class="action" type="button" onclick={() => (editing = true)}>Edit</button>
						{/if}
						{#if showHide}
							<form
								method="POST"
								action="?/hideComment"
								use:enhance={() => {
									const hidden = !comment.hidden
									onhiddenchange?.(comment.uri, hidden)
									return ({ result }) => {
										if (result.type === 'success') return
										onhiddenchange?.(comment.uri, !hidden)
										onerror?.(errorFrom(result, 'Could not update comment. Try again.'))
									}
								}}
							>
								<input type="hidden" name="uri" value={comment.uri} />
								<input type="hidden" name="hidden" value={String(!comment.hidden)} />
								<button class="action" type="submit">
									{comment.hidden ? 'Restore' : 'Remove'}
								</button>
							</form>
						{/if}
						{#if canDelete}
							<form
								method="POST"
								action="?/deleteComment"
								use:enhance={({ cancel }) => {
									if (!confirm('Delete this comment?')) {
										cancel()
										return
									}
									const removed = comment
									onremove?.(removed.uri)
									return ({ result }) => {
										if (result.type === 'success') return
										onrestore?.(removed)
										onerror?.(errorFrom(result, 'Could not delete comment. Try again.'))
									}
								}}
							>
								<input type="hidden" name="uri" value={comment.uri} />
								<button class="action" type="submit">Delete</button>
							</form>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	{/if}
</li>

<style>
.comment {
	display: grid;
	grid-template-columns: 1.25rem 1fr auto;
	gap: 12px 8px;
	align-items: center;
	scroll-margin-block-start: 24px;

	&.hidden :is(.byline, .text) {
		opacity: 0.6;
	}
}

/* Same size as the activity feed's avatars. */
.avatar {
	display: block;
	inline-size: 1.25rem;
	block-size: 1.25rem;
}

.byline {
	display: flex;
	flex-wrap: wrap;
	gap: 4px 8px;
	align-items: center;
	min-inline-size: 0;
	font-size: 0.875rem;
	color: var(--color-grey-400);
	letter-spacing: 0.02em;
}

.profile-link,
.parent-link {
	overflow-wrap: anywhere;
	text-decoration: none;
}

.profile-link {
	font-weight: 600;
	color: var(--color-grey-200);

	&:hover {
		color: var(--color-grey-050);
	}
}

.replying {
	overflow-wrap: anywhere;
}

.parent-link {
	display: inline-flex;
	gap: 4px;
	align-items: center;
	color: var(--color-grey-300);

	:global(svg) {
		color: var(--color-grey-500);
	}

	&:hover {
		color: var(--color-grey-100);
	}
}

.tag {
	padding: 3px 5px;
	font-size: 0.75rem;
	line-height: 1;
	color: var(--color-grey-300);
	border: 1px solid var(--color-grey-600);
	border-radius: 4px;
}

.when {
	display: flex;
	gap: 8px;
	align-items: center;
	justify-content: end;
	font-size: 0.75rem;
	color: var(--color-grey-400);
	letter-spacing: 0.02em;
	white-space: nowrap;
}

.text {
	grid-column: 2 / -1;
	color: var(--color-grey-100);
	overflow-wrap: anywhere;
	white-space: pre-line;
}

.edit {
	display: grid;
	grid-column: 2 / -1;
	gap: 8px;

	textarea {
		inline-size: 100%;
		padding: var(--space-2) var(--space-3);
		font: inherit;
		color: var(--color-text);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius);
	}
}

.edit-actions {
	display: flex;
	gap: 4px;
	margin-inline-start: -6px;
}

.notice {
	font-style: italic;
	color: var(--color-grey-400);
}

.actions {
	display: flex;
	flex-wrap: wrap;
	grid-column: 2 / -1;
	gap: 4px 20px;
	align-items: center;
	margin-inline-start: -6px;
}

.group {
	display: flex;
	gap: 4px;
	align-items: center;
}

/* Matches the LikeButton's small size and label. */
.action {
	display: flex;
	gap: 4px;
	align-items: center;
	padding: 4px 6px;
	font-family: var(--font-ui);
	font-size: 0.8125rem;
	font-weight: 600;
	color: var(--color-blue-100);
	letter-spacing: 0.01em;
	cursor: pointer;
	background: none;
	border: none;
	border-radius: 4px;

	:global(svg) {
		font-size: 16px;
		color: var(--color-grey-500);
	}

	&:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	&:disabled {
		cursor: default;
		opacity: 0.5;
	}

	&:hover:not(:disabled) {
		color: var(--color-grey-050);
	}
}
</style>
