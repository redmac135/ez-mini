<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import JourneyDayGroup from './JourneyDayGroup.svelte';
	import type { JourneyEntry, TimelineItem } from './journey';
	import type { LifeLogItem } from './journey/life-log';
	import { journeyDateKey } from './journey/navigation';

	let {
		entries = [],
		logs = [],
		emptyDay = null,
		onOpen = () => {},
		onWriteFor = () => {}
	}: {
		entries?: JourneyEntry[];
		/** Rows from repeat and connect, already limited to the days the entries cover. */
		logs?: LifeLogItem[];
		/** A day the calendar jumped to; shown even with nothing on it, so it can be written for. */
		emptyDay?: string | null;
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
		onWriteFor?: (day: string) => void;
	} = $props();

	const dateFormat = new Intl.DateTimeFormat(undefined, {
		weekday: 'short',
		month: 'long',
		day: 'numeric',
		year: 'numeric'
	});

	const groups = $derived.by(() => {
		const items: TimelineItem[] = [
			...entries.map((entry) => ({ kind: 'entry' as const, at: entry.createdAt, entry })),
			...logs.map((log) => ({ kind: 'log' as const, at: log.at, log }))
		].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
		const grouped = new SvelteMap<string, { key: string; label: string; items: TimelineItem[] }>();
		for (const item of items) {
			const key = item.kind === 'log' ? item.log.date : journeyDateKey(new Date(item.at));
			const group = grouped.get(key) ?? {
				key,
				label: dateFormat.format(new Date(`${key}T12:00:00`)),
				items: []
			};
			group.items.push(item);
			grouped.set(key, group);
		}
		if (emptyDay && !grouped.has(emptyDay)) {
			grouped.set(emptyDay, {
				key: emptyDay,
				label: dateFormat.format(new Date(`${emptyDay}T12:00:00`)),
				items: []
			});
		}
		return [...grouped.values()].sort((a, b) => b.key.localeCompare(a.key));
	});
</script>

<section class="timeline" aria-label="Journal entries by date">
	{#if groups.length}
		<div class="timeline-groups">
			{#each groups as group (group.key)}
				<JourneyDayGroup
					label={group.label}
					date={group.key}
					items={group.items}
					{onOpen}
					{onWriteFor}
				/>
			{/each}
		</div>
	{/if}
</section>

<style>
	.timeline {
		width: 100%;
		margin: 0;
	}

	.timeline-groups {
		position: relative;
		padding-left: var(--space-5);
	}

	.timeline-groups::before {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0.35rem;
		width: 1px;
		background: var(--color-border);
		content: '';
	}
</style>
