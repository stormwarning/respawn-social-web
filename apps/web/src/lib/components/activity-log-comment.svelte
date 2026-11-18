<script lang="ts">
import { page } from '$app/state'
import type { RespawnLogRecord } from '$lib/atproto/log'
import ActivityBase from './activity-base.svelte'
import ClampText from './clamp-text.svelte'

interface CommentActor {
	did: string
	name: string
	url: string
	avatar?: string | null
}

interface Props {
	actor: CommentActor
	/** The log commented on and its author. Only a log with a review takes comments. */
	log: { url: string; author: CommentActor; record: RespawnLogRecord }
	/** The start of the comment, as the appview quotes it. */
	comment: { uri: string; text: string }
	createdAt?: string
}

let { actor, log, comment, createdAt }: Props = $props()

let viewerDid = $derived(page.data.user?.did ?? null)
let actorIsViewer = $derived(actor.did === viewerDid)
let authorIsViewer = $derived(log.author.did === viewerDid)
</script>

<ActivityBase showAvatar={!actorIsViewer} avatar={actor.avatar} {createdAt}>
	<div class="log-comment-activity">
		<div>
			{#if actorIsViewer}
				<span>You</span>
			{:else}
				<a class="profile-link" href={actor.url}>{actor.name}</a>
			{/if}
			commented on
			<span class="profile">
				{#if authorIsViewer}your{:else}{log.author.name}’s{/if}
			</span>
			<a class="activity-link" href={log.url}>
				review of <span class="activity-game">{log.record.game.title}</span>
			</a>
		</div>
		{#if comment.text}
			<blockquote class="snippet"><ClampText text={comment.text} /></blockquote>
		{/if}
	</div>
</ActivityBase>

<style>
.log-comment-activity {
	display: flex;
	flex-direction: column;
	gap: 12px;
}

.snippet {
	margin: 0;
	padding-inline-start: 12px;
	color: var(--color-grey-200);
	border-inline-start: 2px solid var(--color-grey-600);
}
</style>
