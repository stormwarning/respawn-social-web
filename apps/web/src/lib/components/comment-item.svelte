<script lang="ts">
import { enhance } from '$app/forms'
import type { HydratedComment } from '$lib/server/comments'
import AvatarImage from './avatar-image.svelte'

interface Props {
	comment: HydratedComment
	/** The viewer wrote it, so they can delete it. */
	canDelete?: boolean
	/** The viewer wrote the log, so they can hide it. */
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
	canDelete = false,
	canHide = false,
	onremove,
	onrestore,
	onhiddenchange,
	onerror,
}: Props = $props()

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium' })

let name = $derived(comment.author.displayName ?? comment.author.handle ?? comment.author.did)
let profileUrl = $derived(`/${comment.author.handle ?? comment.author.did}/`)

function errorFrom(result: { type: string; data?: Record<string, unknown> }, fallback: string) {
	const message = result.type === 'failure' ? result.data?.error : undefined
	return typeof message === 'string' ? message : fallback
}
</script>

<li class={{ comment: true, hidden: comment.hidden }}>
	<a class="avatar" href={profileUrl} aria-hidden="true" tabindex="-1">
		<AvatarImage image={comment.author.avatarUrl} />
	</a>
	<div class="body">
		<p class="meta">
			<a class="profile-link" href={profileUrl}>{name}</a>
			<time datetime={comment.createdAt}>{dateFormat.format(new Date(comment.createdAt))}</time>
			{#if comment.hidden}<span class="hidden-label">Hidden</span>{/if}
		</p>
		<p class="text">{comment.text}</p>
		{#if canDelete || canHide}
			<div class="actions">
				{#if canHide}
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
						<button class="action" type="submit">{comment.hidden ? 'Unhide' : 'Hide'}</button>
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
</li>

<style>
.comment {
	display: grid;
	grid-template-columns: 1.5rem 1fr;
	gap: 12px;

	&.hidden .body {
		opacity: 0.6;
	}
}

.avatar {
	display: block;
	inline-size: 1.5rem;
	block-size: 1.5rem;
}

.body {
	display: flex;
	flex-direction: column;
	gap: 10px;
	min-inline-size: 0;
}

.meta {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	align-items: baseline;
	font-size: 0.875rem;
	text-box: trim-both cap alphabetic;

	time,
	.hidden-label {
		font-size: 0.75rem;
		color: var(--color-grey-400);
	}
}

.text {
	color: var(--color-grey-100);
	overflow-wrap: anywhere;
	white-space: pre-line;
}

.actions {
	display: flex;
	gap: 12px;
}

.action {
	padding: 0;
	font: inherit;
	font-size: 0.75rem;
	color: var(--color-grey-400);
	cursor: pointer;
	background: none;
	border: none;

	&:hover {
		color: var(--color-grey-100);
	}

	&:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
}
</style>
