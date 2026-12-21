<script lang="ts">
	import {
		channelActionLabel,
		channelHref,
		channelLabel,
		interactionChannelLabel,
		pinnedChannel
	} from '../connect/channels.ts';
	import { formatDay, formatInterval, formatSpan, type DayKey } from '../connect/dates.ts';
	import {
		displayName,
		initials,
		nextUpSections,
		upcomingItems,
		type ContactStatus
	} from '../connect/model.ts';
	import type { Channel } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		statuses,
		today,
		notice = '',
		onBack,
		onOpen,
		onDone,
		onSnooze,
		onUndo,
		onCopy
	}: {
		statuses: ContactStatus[];
		today: DayKey;
		notice?: string;
		onBack: () => void;
		onOpen: (id: string) => void;
		onDone: (status: ContactStatus) => void;
		onSnooze: (status: ContactStatus) => void;
		onUndo?: () => void;
		onCopy: (text: string, label: string) => void;
	} = $props();

	const currentYear = $derived(Number(today.slice(0, 4)));
	const overdue = $derived(
		nextUpSections(statuses).find((section) => section.label === 'Overdue')?.items ?? []
	);
	const upcoming = $derived(upcomingItems(statuses, today, 30).slice(0, 8));

	function overLine(status: ContactStatus) {
		const goal = status.checkIn.overdue ? status.checkIn : status.meetup;
		const what = status.checkIn.overdue ? 'Check in' : 'Meet up';
		return `${what} ${formatInterval(goal.intervalDays!)} · ${formatSpan(goal.daysLeft!)} over`;
	}

	function lastLine(status: ContactStatus) {
		const last = status.checkIn.last;
		if (!last) return 'Nothing logged yet';
		const how =
			last.data.type === 'meetup'
				? `meetup${last.data.place ? ` in ${last.data.place}` : ''}`
				: interactionChannelLabel(last.data.channel) || 'check-in';
		return `Last: ${how}, ${formatDay(last.data.date, currentYear)}`;
	}

	function reach(channel: Channel) {
		const href = channelHref(channel);
		if (!href) onCopy(channel.value, channelLabel(channel));
		else if (href.startsWith('http')) window.open(href, '_blank', 'noopener');
		else window.location.href = href;
	}

	const KIND_LABELS = { birthday: 'birthday', checkin: 'check in', meetup: 'meet up' } as const;
</script>

<section class="ec-screen" aria-label="Catch up">
	<header class="ec-header nav">
		<div class="title">
			<button type="button" class="ec-icon-button" aria-label="Back to contacts" onclick={onBack}>
				<ConnectIcon name="back" />
			</button>
			<h1>Catch up</h1>
		</div>
	</header>

	{#if notice}
		<div class="notice" role="status">
			<span>{notice}</span>
			{#if onUndo}<button type="button" onclick={onUndo}>Undo</button>{/if}
		</div>
	{/if}

	<h2 class="ec-section-label">Overdue</h2>
	{#if overdue.length === 0}
		<p class="clear ec-muted">You're all caught up.</p>
	{:else}
		<ul class="people">
			{#each overdue as status (status.contact.id)}
				{@const channel = pinnedChannel(status.contact.data)}
				<li>
					<button type="button" class="who" onclick={() => onOpen(status.contact.id)}>
						<span class="ec-avatar">{initials(status.contact.data)}</span>
						<span class="lines">
							<span class="name">{displayName(status.contact.data)}</span>
							<span class="ec-warning-text small">{overLine(status)}</span>
							<span class="ec-muted small">{lastLine(status)}</span>
						</span>
					</button>
					<div class="actions">
						{#if channel}
							<button
								type="button"
								class="ec-primary small"
								aria-label={channelActionLabel(channel)}
								onclick={() => reach(channel)}>{channelLabel(channel)}</button
							>
						{/if}
						<button
							type="button"
							class="ec-secondary small"
							aria-label={`Log a check-in with ${displayName(status.contact.data)} today`}
							onclick={() => onDone(status)}>Done</button
						>
						<button
							type="button"
							class="ec-secondary small"
							aria-label={`Snooze ${displayName(status.contact.data)} for 1 week`}
							onclick={() => onSnooze(status)}>Snooze 1 week</button
						>
					</div>
				</li>
			{/each}
		</ul>
	{/if}

	{#if upcoming.length}
		<h2 class="ec-section-label">Coming up</h2>
		<ul class="upcoming">
			{#each upcoming as item (`${item.contact.id}-${item.kind}`)}
				<li>
					<button type="button" onclick={() => onOpen(item.contact.id)}>
						<span>{displayName(item.contact.data)} · {KIND_LABELS[item.kind]}</span>
						<span class="ec-muted"
							>{item.on === today ? 'Today' : formatDay(item.on, currentYear)}</span
						>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.nav {
		padding-left: var(--space-2);
	}

	.title {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.notice {
		display: flex;
		justify-content: space-between;
		gap: var(--space-3);
		margin: var(--space-2) var(--space-4) 0;
		padding: var(--space-3);
		border-radius: var(--radius-2);
		background: var(--color-hover);
		font-size: var(--font-size-sm);
	}

	.notice button {
		padding: 0;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}

	.clear {
		margin: 0;
		padding: var(--space-2) var(--space-4);
	}

	.people,
	.upcoming {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.people li {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--color-border);
	}

	.who {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: 0;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.lines {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.name {
		font-size: var(--font-size-xl);
	}

	.small {
		font-size: var(--font-size-sm);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		padding-left: 3rem;
	}

	.upcoming button {
		display: flex;
		justify-content: space-between;
		gap: var(--space-3);
		width: 100%;
		padding: var(--space-2) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.upcoming button:hover {
		background: var(--color-hover);
	}
</style>
