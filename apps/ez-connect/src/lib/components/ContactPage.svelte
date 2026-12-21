<script lang="ts">
	import {
		channelActionLabel,
		channelHref,
		channelLabel,
		interactionChannelLabel,
		pinnedChannel
	} from '../connect/channels.ts';
	import {
		daysBetween,
		formatBirthday,
		formatDay,
		formatInterval,
		formatSpan,
		type DayKey
	} from '../connect/dates.ts';
	import { displayName, initials, type ContactStatus, type GoalState } from '../connect/model.ts';
	import { describeOffset, isTimeZone, localTimeIn } from '../connect/timezones.ts';
	import type { Channel, StoredContact, StoredInteraction } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import ContactTimeline from './ContactTimeline.svelte';

	let {
		status,
		interactions,
		contactsById,
		today,
		now,
		onBack,
		onEdit,
		onLogCheckIn,
		onLogMeetup,
		onPin,
		onCopy,
		onDeleteInteraction
	}: {
		status: ContactStatus;
		/** This contact's counted interactions, newest first. */
		interactions: StoredInteraction[];
		contactsById: Map<string, StoredContact>;
		today: DayKey;
		now: Date;
		onBack: () => void;
		onEdit: () => void;
		onLogCheckIn: () => void;
		onLogMeetup: () => void;
		onPin: (channelId: string) => void;
		onCopy: (text: string, label: string) => void;
		onDeleteInteraction: (interaction: StoredInteraction) => void;
	} = $props();

	const data = $derived(status.contact.data);
	const currentYear = $derived(Number(today.slice(0, 4)));
	const pinned = $derived(pinnedChannel(data));
	const zone = $derived(isTimeZone(data.timeZone) ? data.timeZone : null);
	const overdueLabel = $derived.by(() => {
		if (status.snoozed || !status.overdue) return '';
		const parts: string[] = [];
		if (status.checkIn.overdue) parts.push(`Check-in ${formatSpan(status.checkIn.daysLeft!)} over`);
		if (status.meetup.overdue) parts.push(`Meetup ${formatSpan(status.meetup.daysLeft!)} over`);
		return parts.join(' · ');
	});

	function progress(goal: GoalState) {
		if (!goal.intervalDays || goal.daysLeft === null) return 0;
		const used = goal.intervalDays - goal.daysLeft;
		return Math.min(100, Math.max(0, (used / goal.intervalDays) * 100));
	}

	function lastLine(goal: GoalState, kind: 'checkin' | 'meetup') {
		const last = goal.last;
		const parts: string[] = [];
		if (last) {
			const how =
				kind === 'meetup' || last.data.type === 'meetup'
					? last.data.place
						? `in ${last.data.place}`
						: 'meetup'
					: interactionChannelLabel(last.data.channel)
						? `on ${interactionChannelLabel(last.data.channel)}`
						: '';
			parts.push(`Last ${formatDay(last.data.date, currentYear)}${how ? ` ${how}` : ''}`);
		} else {
			parts.push('Nothing logged yet');
		}
		if (goal.dueOn) {
			parts.push(
				goal.overdue
					? `was due ${formatDay(goal.dueOn, currentYear)}`
					: `next by ${formatDay(goal.dueOn, currentYear)}`
			);
		}
		return parts.join(' · ');
	}

	function birthdayLine() {
		const when = formatBirthday(data.birthday);
		if (!when || !status.birthdayOn) return when;
		const days = daysBetween(today, status.birthdayOn);
		return `${when} · ${days === 0 ? 'today' : `in ${days} ${days === 1 ? 'day' : 'days'}`}`;
	}

	function openChannel(channel: Channel) {
		const href = channelHref(channel);
		if (!href) onCopy(channel.value, channelLabel(channel));
		else if (href.startsWith('http')) window.open(href, '_blank', 'noopener');
		else window.location.href = href;
	}
</script>

<section class="ec-screen contact-screen" aria-label={displayName(data)}>
	<header class="ec-header nav">
		<button type="button" class="ec-icon-button" aria-label="Back to contacts" onclick={onBack}>
			<ConnectIcon name="back" />
		</button>
		<button type="button" class="ec-icon-button" aria-label="Edit contact" onclick={onEdit}>
			<ConnectIcon name="edit" size={18} />
		</button>
	</header>

	<div class="hero">
		<span class="ec-avatar big">{initials(data)}</span>
		<h1>{displayName(data)}</h1>
		{#if data.city || zone}
			<p class="ec-muted">
				{[data.city, zone ? `${localTimeIn(zone, now)} there` : ''].filter(Boolean).join(' · ')}
			</p>
		{/if}
		{#if overdueLabel}<span class="overdue-chip">{overdueLabel}</span>{/if}
		{#if status.snoozed && data.snoozedUntil}
			<span class="ec-muted small">Snoozed until {formatDay(data.snoozedUntil, currentYear)}</span>
		{/if}
	</div>

	<div class="actions">
		{#if pinned}
			<button type="button" class="ec-primary main-action" onclick={() => openChannel(pinned)}>
				<ConnectIcon name="message" size={18} />
				<span class="grow">{channelActionLabel(pinned)}</span>
				{#if data.pinnedChannelId === pinned.id}<span class="tag">PINNED</span>{/if}
			</button>
		{/if}
		<div class="row-actions">
			<button type="button" class="ec-secondary" onclick={onLogCheckIn}>Log check-in</button>
			<button type="button" class="ec-secondary" onclick={onLogMeetup}>Log meetup</button>
		</div>
	</div>

	{#if data.channels.length}
		<h2 class="ec-section-label">Channels</h2>
		<ul class="channels">
			{#each data.channels as channel (channel.id)}
				{@const isPinned = data.pinnedChannelId === channel.id}
				<li>
					<span class="channel-kind">{channelLabel(channel)}</span>
					<button type="button" class="channel-value" onclick={() => openChannel(channel)}>
						{channel.value}
					</button>
					<button
						type="button"
						class="ec-icon-button pin"
						class:pinned={isPinned}
						aria-label={isPinned
							? 'Usual channel'
							: `Make ${channelLabel(channel)} the usual channel`}
						aria-pressed={isPinned}
						onclick={() => onPin(channel.id)}
					>
						<ConnectIcon name="pin" size={16} filled={isPinned} />
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	<h2 class="ec-section-label">Keep in touch</h2>
	<div class="goals">
		{#each [{ label: 'Check in', goal: status.checkIn, kind: 'checkin' as const }, { label: 'Meet up', goal: status.meetup, kind: 'meetup' as const }] as item (item.kind)}
			<div class="goal">
				<div class="goal-head">
					<span class="goal-name">{item.label}</span>
					<span class="ec-muted"
						>{item.goal.intervalDays ? formatInterval(item.goal.intervalDays) : 'off'}</span
					>
				</div>
				{#if item.goal.intervalDays}
					<div
						class="bar"
						role="progressbar"
						aria-label={`${item.label} progress`}
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={Math.round(progress(item.goal))}
					>
						<div
							class:overdue={item.goal.overdue && !status.snoozed}
							style:width={`${progress(item.goal)}%`}
						></div>
					</div>
				{/if}
				<span class="goal-line" class:ec-warning-text={item.goal.overdue && !status.snoozed}
					>{lastLine(item.goal, item.kind)}</span
				>
			</div>
		{/each}
	</div>

	{#if data.birthday || data.city || zone || data.notes}
		<h2 class="ec-section-label">Details</h2>
		<dl class="details">
			{#if data.birthday}<div>
					<dt>Birthday</dt>
					<dd>{birthdayLine()}</dd>
				</div>{/if}
			{#if data.city}<div>
					<dt>City</dt>
					<dd>{data.city}</dd>
				</div>{/if}
			{#if zone}<div>
					<dt>Time zone</dt>
					<dd>{zone} · {describeOffset(zone, now)}</dd>
				</div>{/if}
			{#if data.notes}<div>
					<dt>Notes</dt>
					<dd class="notes">{data.notes}</dd>
				</div>{/if}
		</dl>
	{/if}

	<h2 class="ec-section-label">Timeline</h2>
	<ContactTimeline
		contactId={status.contact.id}
		{interactions}
		{contactsById}
		{currentYear}
		onDelete={onDeleteInteraction}
	/>
</section>

<style>
	.nav {
		padding: var(--space-2);
	}

	.hero {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: 0 var(--space-4);
	}

	.big {
		width: 4rem;
		height: 4rem;
		font-size: 1.1rem;
	}

	h1 {
		margin: var(--space-1) 0 0;
		font-size: 1.25rem;
	}

	.hero p {
		margin: 0;
	}

	.small {
		font-size: var(--font-size-sm);
	}

	.overdue-chip {
		align-self: flex-start;
		margin-top: var(--space-1);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-round);
		background: var(--color-warning-surface);
		color: var(--color-warning);
		font-size: var(--font-size-sm);
	}

	.actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-4) var(--space-4) 0;
	}

	.main-action {
		justify-content: flex-start;
		min-height: 3.25rem;
	}

	.grow {
		flex: 1;
		text-align: left;
	}

	.tag {
		font-size: var(--font-size-2xs);
		opacity: 0.8;
	}

	.row-actions {
		display: flex;
		gap: var(--space-2);
	}

	.row-actions > * {
		flex: 1;
	}

	.channels {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.channels li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 3rem;
		padding: 0 var(--space-2) 0 var(--space-4);
	}

	.channel-kind {
		flex: none;
		width: 5.5rem;
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.channel-value {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		padding: var(--space-2) 0;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}

	.pin {
		color: var(--color-subtle);
	}

	.pin.pinned {
		color: var(--color-fg);
	}

	.goals {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding: 0 var(--space-4);
	}

	.goal {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.goal-head {
		display: flex;
		justify-content: space-between;
	}

	.goal-name {
		font-weight: 500;
	}

	.bar {
		height: 4px;
		overflow: hidden;
		border-radius: var(--radius-round);
		background: var(--color-hover);
	}

	.bar div {
		height: 100%;
		background: var(--color-fg);
	}

	.bar div.overdue {
		background: var(--color-warning);
	}

	.goal-line {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
	}

	.goal-line.ec-warning-text {
		color: var(--color-warning);
	}

	.details {
		margin: 0;
	}

	.details div {
		display: grid;
		grid-template-columns: 6.5rem minmax(0, 1fr);
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-top: 1px solid var(--color-border);
	}

	.details div:last-child {
		border-bottom: 1px solid var(--color-border);
	}

	dt {
		color: var(--color-subtle);
	}

	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}

	.notes {
		line-height: 1.5;
		white-space: pre-wrap;
	}
</style>
