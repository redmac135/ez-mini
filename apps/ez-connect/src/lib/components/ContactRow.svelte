<script lang="ts">
	import { formatSpan } from '../connect/dates.ts';
	import { initials, type ContactStatus } from '../connect/model.ts';

	let {
		status,
		showDue = false,
		showCity = true,
		onOpen
	}: {
		status: ContactStatus;
		showDue?: boolean;
		/** Off when the list is already grouped by city. */
		showCity?: boolean;
		onOpen: (id: string) => void;
	} = $props();

	const data = $derived(status.contact.data);
	const sub = $derived(
		[showCity ? data.city.trim() : '', data.company?.trim() ?? ''].filter(Boolean).join(' · ')
	);
	const when = $derived.by(() => {
		if (status.snoozed) return 'snoozed';
		const days = status.nextDaysLeft;
		if (days === null) return '';
		if (days < 0) return `${formatSpan(days)} over`;
		if (days === 0) return 'today';
		return `in ${formatSpan(days)}`;
	});
</script>

<button type="button" class="ec-row" onclick={() => onOpen(status.contact.id)}>
	<span class="ec-avatar">{initials(data)}</span>
	<span class="name-block">
		<span class="name">
			{#if data.firstName}{data.firstName}{/if}
			{#if data.lastName}<b>{data.lastName}</b>{/if}
			{#if !data.firstName && !data.lastName}No name{/if}
		</span>
		{#if sub}<span class="sub">{sub}</span>{/if}
	</span>
	{#if showDue && when}
		<span class="when" class:ec-warning-text={status.overdue}>{when}</span>
	{/if}
	{#if status.overdue}
		<span class="ec-dot" role="img" aria-label="Overdue"></span>
	{/if}
</button>

<style>
	.ec-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		box-sizing: border-box;
		width: 100%;
		min-height: 3.5rem;
		padding: var(--space-2) 1.75rem var(--space-2) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.name-block {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.name {
		overflow: hidden;
		font-size: var(--font-size-xl);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.sub,
	.when {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.sub {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.when {
		white-space: nowrap;
	}

	.when.ec-warning-text {
		color: var(--color-warning);
	}
</style>
