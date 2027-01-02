<script lang="ts">
	import { FloatingMenu } from '@ez/ui';
	import { describeCadence } from '../connect/cadence.ts';
	import { channelActionLabel, channelHref, channelLabel } from '../connect/channels.ts';
	import {
		daysBetween,
		formatBirthday,
		formatDay,
		formatSpan,
		type DayKey
	} from '../connect/dates.ts';
	import {
		displayName,
		initials,
		orderedChannels,
		type ContactStatus,
		type GoalState
	} from '../connect/model.ts';
	import { displayPhone } from '../connect/phone.ts';
	import { contactTags } from '../connect/tags.ts';
	import { isTimeZone, localTimeIn } from '../connect/timezones.ts';
	import type { Channel, StoredContact, StoredInteraction } from '../connect/types.ts';
	import ConnectIcon from './ConnectIcon.svelte';
	import ContactTimeline from './ContactTimeline.svelte';
	import ServiceIcon from './ServiceIcon.svelte';

	let {
		status,
		interactions,
		contactsById,
		today,
		now,
		onBack,
		onEdit,
		onDelete,
		onLogCheckIn,
		onLogMeetup,
		onCopy,
		onTag,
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
		onDelete: () => void;
		onLogCheckIn: () => void;
		onLogMeetup: () => void;
		onCopy: (text: string, label: string) => void;
		/** Opens the list showing everyone with this tag. */
		onTag?: (tag: string) => void;
		onDeleteInteraction: (interaction: StoredInteraction) => void;
	} = $props();

	const data = $derived(status.contact.data);
	const currentYear = $derived(Number(today.slice(0, 4)));
	const channels = $derived(orderedChannels(data));
	const tags = $derived(contactTags(data));
	const usual = $derived(channels[0] ?? null);
	let menuOpen = $state(false);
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

	/** "19d over", "by Aug 14", or "" when the goal is off. */
	function goalRight(goal: GoalState) {
		if (!goal.dueOn || goal.daysLeft === null) return '';
		if (goal.overdue && !status.snoozed) return `${formatSpan(goal.daysLeft)} over`;
		return `by ${formatDay(goal.dueOn, currentYear)}`;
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
		<div class="anchor">
			<button
				type="button"
				class="ec-icon-button"
				aria-label="Contact menu"
				aria-haspopup="menu"
				aria-expanded={menuOpen}
				onclick={() => (menuOpen = !menuOpen)}
			>
				<ConnectIcon name="more" />
			</button>
			{#if menuOpen}
				<FloatingMenu label="Contact menu" onDismiss={() => (menuOpen = false)}>
					<button
						type="button"
						role="menuitem"
						onclick={() => {
							menuOpen = false;
							onEdit();
						}}>Edit contact</button
					>
					<button
						type="button"
						role="menuitem"
						class="danger"
						onclick={() => {
							menuOpen = false;
							onDelete();
						}}>Delete contact</button
					>
				</FloatingMenu>
			{/if}
		</div>
	</header>

	<div class="hero">
		<span class="ec-avatar big">{initials(data)}</span>
		<h1>{displayName(data)}</h1>
		{#if data.company?.trim()}<p class="ec-muted">{data.company}</p>{/if}
		{#if data.city || zone}
			<p class="ec-muted">
				{[data.city, zone ? `${localTimeIn(zone, now)} local` : ''].filter(Boolean).join(' · ')}
			</p>
		{/if}
		{#if tags.length}
			<div class="tags">
				{#each tags as tag (tag)}
					{#if onTag}
						<button
							type="button"
							class="tag"
							aria-label={`Show everyone tagged ${tag}`}
							onclick={() => onTag?.(tag)}>{tag}</button
						>
					{:else}
						<span class="tag">{tag}</span>
					{/if}
				{/each}
			</div>
		{/if}
		{#if overdueLabel}<span class="overdue-chip">{overdueLabel}</span>{/if}
		{#if status.snoozed && data.snoozedUntil}
			<span class="ec-muted small">Snoozed until {formatDay(data.snoozedUntil, currentYear)}</span>
		{/if}
	</div>

	<div class="actions">
		{#if usual}
			<button type="button" class="ec-primary main-action" onclick={() => openChannel(usual)}>
				<span class="tile on-dark"><ServiceIcon kind={usual.type} size={16} /></span>
				<span class="grow">{channelActionLabel(usual)}</span>
			</button>
		{/if}
		<div class="row-actions">
			<button type="button" class="ec-secondary" onclick={onLogCheckIn}>
				<ConnectIcon name="check" size={16} />Check in
			</button>
			<button type="button" class="ec-secondary" onclick={onLogMeetup}>
				<ConnectIcon name="people" size={16} />Meetup
			</button>
		</div>
	</div>

	{#if channels.length}
		<h2 class="ec-section-label">Channels</h2>
		<ul class="channels">
			{#each channels as channel (channel.id)}
				<li>
					<button type="button" class="channel" onclick={() => openChannel(channel)}>
						<span class="tile"><ServiceIcon kind={channel.type} size={16} /></span>
						<span class="channel-value">{displayPhone(channel.value)}</span>
						<span class="channel-kind">{channelLabel(channel)}</span>
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	<h2 class="ec-section-label">Keep in touch</h2>
	{#if data.meetsRegularly}
		<p class="regular ec-muted">You meet regularly, so these don't come due.</p>
	{/if}
	<div class="goals">
		{#each [{ label: 'Check in', goal: status.checkIn, kind: 'checkin' as const }, { label: 'Meet up', goal: status.meetup, kind: 'meetup' as const }] as item (item.kind)}
			{@const late = item.goal.overdue && !status.snoozed}
			<div class="goal">
				<div class="goal-head">
					<span
						>{item.label} · {item.goal.intervalDays
							? describeCadence(item.goal.intervalDays)
							: 'off'}</span
					>
					<span class="goal-right" class:ec-warning-text={late}>{goalRight(item.goal)}</span>
				</div>
				{#if item.goal.intervalDays && !data.meetsRegularly}
					<div
						class="bar"
						role="progressbar"
						aria-label={`${item.label} progress`}
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={Math.round(progress(item.goal))}
					>
						<div class:overdue={late} style:width={`${progress(item.goal)}%`}></div>
					</div>
				{/if}
			</div>
		{/each}
	</div>

	{#if data.howWeMet?.trim() || data.birthday || data.notes}
		<h2 class="ec-section-label">About</h2>
		<dl class="details">
			{#if data.howWeMet?.trim()}<div>
					<dt>Met</dt>
					<dd>{data.howWeMet}</dd>
				</div>{/if}
			{#if data.birthday}<div>
					<dt>Birthday</dt>
					<dd>{birthdayLine()}</dd>
				</div>{/if}
			{#if data.notes}<div>
					<dt>Notes</dt>
					<dd class="notes">{data.notes}</dd>
				</div>{/if}
		</dl>
	{/if}

	{#if interactions.length}
		<h2 class="ec-section-label">Timeline</h2>
		<ContactTimeline
			contactId={status.contact.id}
			{interactions}
			{contactsById}
			{currentYear}
			onDelete={onDeleteInteraction}
		/>
	{/if}
</section>

<style>
	.nav {
		padding-left: var(--space-2);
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

	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: var(--space-1);
	}

	.tag {
		display: inline-flex;
		align-items: center;
		min-height: 1.75rem;
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: transparent;
		color: var(--color-muted);
		font: inherit;
		font-size: var(--font-size-sm);
	}

	button.tag {
		cursor: pointer;
	}

	button.tag:hover {
		background: var(--color-hover);
		color: var(--color-fg);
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

	.channel {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		box-sizing: border-box;
		width: 100%;
		min-height: 3rem;
		padding: var(--space-1) var(--space-4);
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.channel:hover {
		background: var(--color-hover);
	}

	.channel-value {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.channel-kind {
		flex: none;
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.tile {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		box-sizing: border-box;
		width: 2rem;
		height: 2rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
	}

	.tile.on-dark {
		border-color: color-mix(in srgb, var(--color-bg) 35%, transparent);
	}

	:global(body[data-theme='dark']) .tile.on-dark {
		border-color: var(--color-border);
	}

	.anchor {
		position: relative;
	}

	:global(.floating-menu button.danger) {
		color: var(--color-danger);
	}

	.goal-right {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}

	.regular {
		margin: 0;
		padding: 0 var(--space-4) var(--space-3);
		font-size: var(--font-size-sm);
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
