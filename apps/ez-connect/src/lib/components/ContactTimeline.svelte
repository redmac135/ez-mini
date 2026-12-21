<script lang="ts">
	import { interactionChannelLabel } from '../connect/channels.ts';
	import { formatDay, formatMonth } from '../connect/dates.ts';
	import { displayName } from '../connect/model.ts';
	import type { StoredContact, StoredInteraction } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		contactId,
		interactions,
		contactsById,
		currentYear,
		pageSize = 20,
		onDelete
	}: {
		contactId: string;
		/** Newest first. */
		interactions: StoredInteraction[];
		contactsById: Map<string, StoredContact>;
		currentYear: number;
		pageSize?: number;
		onDelete?: (interaction: StoredInteraction) => void;
	} = $props();

	let shown = $state(0);
	const limit = $derived(Math.max(shown, pageSize));
	const visible = $derived(interactions.slice(0, limit));
	const months = $derived.by(() => {
		const groups: Array<{ key: string; label: string; items: StoredInteraction[] }> = [];
		for (const interaction of visible) {
			const key = interaction.data.date.slice(0, 7);
			const last = groups.at(-1);
			if (last?.key === key) last.items.push(interaction);
			else groups.push({ key, label: formatMonth(interaction.data.date), items: [interaction] });
		}
		return groups;
	});

	function kindLabel(interaction: StoredInteraction) {
		return interaction.data.type === 'meetup' ? 'Meetup' : 'Check-in';
	}

	function meta(interaction: StoredInteraction) {
		const parts = [formatDay(interaction.data.date, currentYear)];
		if (interaction.data.type === 'meetup') {
			if (interaction.data.place) parts.push(interaction.data.place);
		} else if (interaction.data.channel) {
			parts.push(interactionChannelLabel(interaction.data.channel));
		}
		return parts.join(' · ');
	}

	function companions(interaction: StoredInteraction) {
		const others = interaction.data.contactIds
			.filter((id) => id !== contactId)
			.map((id) => contactsById.get(id))
			.filter((contact): contact is StoredContact => Boolean(contact))
			.map((contact) => displayName(contact.data));
		if (!others.length) return '';
		if (others.length <= 2) return `With ${others.join(' and ')}.`;
		return `With ${others.slice(0, 2).join(', ')} and ${others.length - 2} more.`;
	}
</script>

{#if interactions.length === 0}
	<p class="empty ec-muted">Nothing logged yet.</p>
{:else}
	<div class="timeline">
		<div class="line" aria-hidden="true"></div>
		{#each months as month (month.key)}
			<div class="month">
				<h3><span class="dot" aria-hidden="true"></span>{month.label}</h3>
				<ul>
					{#each month.items as interaction (interaction.id)}
						<li class="card">
							<div class="card-head">
								<span class="kind">{kindLabel(interaction)}</span>
								<span>{meta(interaction)}</span>
								{#if interaction.data.source === 'auto'}<span class="auto">auto</span>{/if}
								{#if onDelete}
									<button
										type="button"
										class="delete"
										aria-label={`Delete ${kindLabel(interaction)} on ${formatDay(interaction.data.date, currentYear)}`}
										onclick={() => onDelete(interaction)}
									>
										<ConnectIcon name="close" size={14} />
									</button>
								{/if}
							</div>
							{#if interaction.data.note || companions(interaction)}
								<p>{[interaction.data.note, companions(interaction)].filter(Boolean).join(' ')}</p>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</div>
	{#if interactions.length > limit}
		<button type="button" class="ec-secondary more" onclick={() => (shown = limit + pageSize)}>
			Show earlier · {interactions.length - limit}
		</button>
	{/if}
{/if}

<style>
	.empty {
		margin: 0;
		padding: 0 var(--space-4);
	}

	.timeline {
		position: relative;
		margin: 0 var(--space-4);
		padding-left: var(--space-5);
	}

	.line {
		position: absolute;
		top: 0.5rem;
		bottom: 0;
		left: 5px;
		width: 1px;
		background: var(--color-border);
	}

	.month {
		position: relative;
		padding-bottom: var(--space-4);
	}

	h3 {
		display: flex;
		align-items: center;
		min-height: 2rem;
		margin: 0;
		font-size: var(--font-size-sm);
		font-weight: 500;
	}

	.dot {
		position: absolute;
		left: calc(-1 * var(--space-5));
		box-sizing: border-box;
		width: 10px;
		height: 10px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-border);
	}

	ul {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.card {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-1);
	}

	.card-head {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
	}

	.kind {
		color: var(--color-fg);
		font-weight: 500;
	}

	.auto {
		padding: 1px var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
	}

	.delete {
		display: inline-flex;
		margin-left: auto;
		padding: var(--space-1);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-subtle);
		cursor: pointer;
	}

	.delete:hover {
		background: var(--color-hover);
		color: var(--color-fg);
	}

	p {
		margin: 0;
		line-height: 1.6;
	}

	.more {
		width: calc(100% - 2 * var(--space-4));
		margin: 0 var(--space-4);
	}
</style>
