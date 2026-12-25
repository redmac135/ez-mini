<script lang="ts">
	import type { LifeLogItem } from './journey/life-log';

	let { item }: { item: LifeLogItem } = $props();

	const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
	const ICONS: Record<LifeLogItem['kind'], string> = {
		habit: 'M5 12.5l4.5 4.5L19 7',
		meetup:
			'M9 11a3 3 0 100-6 3 3 0 000 6zM3.5 19a5.5 5.5 0 0111 0M17 12a2.5 2.5 0 100-5M15.5 14.3a4.5 4.5 0 015.5 4.4',
		checkin: 'M5 6h14v10H10l-5 4z',
		person: 'M10 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3.5 20a6.5 6.5 0 0113 0M18 8v6M15 11h6'
	};
	/** What the icon says, for screen readers; the other rows' titles say it already. */
	let hint = $derived(item.kind === 'person' ? 'New person: ' : '');
	// Habit rows carry the day they were done, not a reliable time.
	let time = $derived(item.kind === 'habit' ? '' : timeFormat.format(new Date(item.at)));
</script>

<div class="log-row" data-log-kind={item.kind}>
	<span class="log-icon" aria-hidden="true">
		<svg viewBox="0 0 24 24"><path d={ICONS[item.kind]} /></svg>
	</span>
	<span class="log-text"
		>{#if hint}<span class="visually-hidden">{hint}</span>{/if}<strong>{item.title}</strong
		>{#if item.detail}<span class="log-detail">{` · ${item.detail}`}</span>{/if}</span
	>
	{#if time}<time class="log-time" datetime={item.at}>{time}</time>{/if}
</div>

<style>
	.log-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 1.9rem;
		color: var(--color-muted);
		font-size: var(--font-size-sm);
		line-height: 1.4;
	}
	.log-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 1.4rem;
		height: 1.4rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
	}
	.log-icon svg {
		width: 0.75rem;
		height: 0.75rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.log-text {
		flex: 1;
		min-width: 0;
	}
	.log-text strong {
		color: var(--color-fg);
		font-weight: var(--font-weight-normal);
	}
	.log-time {
		flex: none;
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
