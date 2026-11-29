<script lang="ts">
import type { Snippet } from 'svelte'
import { relativeAge } from '$lib/relative-age'
import AvatarImage from './avatar-image.svelte'

interface Props {
	children: Snippet
	/** Hidden when the row is about the current user — their own avatar adds nothing. */
	showAvatar?: boolean
	avatar?: string | null
	/** ISO timestamp from the record; omitted for optimistic rows. */
	createdAt?: string
}

let { children, showAvatar = true, avatar = null, createdAt }: Props = $props()
</script>

<div class="activity {showAvatar ? 'show-avatar' : ''}">
	{#if showAvatar}
		<div class="activity-avatar">
			<AvatarImage image={avatar} />
		</div>
	{/if}

	{@render children()}

	<div class="activity-timestamp">
		{#if createdAt}
			<time datetime={createdAt} title={new Date(createdAt).toLocaleString()}>
				{relativeAge(createdAt)}
			</time>
		{/if}
	</div>
</div>

<style>
.activity {
	display: grid;
	grid-template-columns: 1fr auto;
	gap: 4px;
	padding: 8px 0;
	font-size: 0.875rem;
	color: var(--color-grey-300);
	letter-spacing: 0.02em;

	:global(> div) {
		text-box: trim-both cap alphabetic;
	}

	&.show-avatar {
		grid-template-columns: 1.25rem 1fr auto;
	}
}

.activity-avatar {
	display: flex;
	align-items: center;
	block-size: 1cap;

	:global(> div) {
		block-size: 1.25rem;
	}
}

:global(.profile-link) {
	font-weight: 600;
	color: var(--color-grey-200);
	text-decoration: none;

	&:hover {
		color: var(--color-grey-050);
	}
}

:global(.activity-backlog) {
	color: var(--color-grey-200);
	text-decoration: none;

	&:hover {
		color: var(--color-grey-050);
	}
}

:global(.activity-verb) {
	color: var(--color-grey-300);
}

:global(.activity-game) {
	color: var(--color-grey-050);
	text-decoration: none;

	&:hover {
		color: var(--color-grey-200);
	}
}

:global(.activity-link) {
	text-decoration: none;

	&:hover {
		color: var(--color-grey-400);

		:global(.activity-verb) {
			color: var(--color-grey-400);
		}

		:global(.activity-game) {
			color: var(--color-grey-200);
		}
	}
}

.activity-timestamp {
	display: flex;
	align-items: center;
	block-size: 1cap;
	font-size: 0.75rem;
	color: var(--color-grey-400);
	letter-spacing: 0.02em;
}
</style>
