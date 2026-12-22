<script lang="ts">
	import JourneyMemory from './JourneyMemory.svelte';
	import type { JourneyEntry } from './journey';
	import type { LifeLogItem } from './journey/life-log';

	let {
		habits = [],
		people = [],
		memories = [],
		signedIn = false,
		today,
		onOpen = () => {}
	}: {
		habits?: { id: string; title: string; count: number; target: number }[];
		people?: LifeLogItem[];
		memories?: JourneyEntry[];
		signedIn?: boolean;
		today: Date;
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
	} = $props();
</script>

<section class="today" aria-label="Today at a glance">
	<h2>Today</h2>
	{#if signedIn}
		<div class="today-block">
			<h3>Habits · from repeat</h3>
			{#each habits as habit (habit.id)}
				<div class="today-row" class:done={habit.count >= habit.target}>
					<span class="today-mark" aria-hidden="true"
						>{habit.count >= habit.target ? '✓' : '○'}</span
					>
					<span class="today-name">{habit.title}</span>
					<span class="today-count">{habit.count}/{habit.target}</span>
				</div>
			{:else}
				<p class="today-empty">No habits yet.</p>
			{/each}
		</div>
		<div class="today-block">
			<h3>People · from connect</h3>
			{#each people as item (item.id)}
				<div class="today-row"><span class="today-name">{item.title}</span></div>
			{:else}
				<p class="today-empty today-dash" aria-label="Nobody yet">—</p>
			{/each}
		</div>
	{/if}
	{#if memories.length}
		<div class="today-block">
			<h3>On this day</h3>
			{#each memories.slice(0, 3) as entry (entry.id)}
				<JourneyMemory {entry} {today} {onOpen} />
			{/each}
		</div>
	{/if}
</section>

<style>
	.today {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}
	h2 {
		margin: 0;
		font-size: var(--font-size-md);
		font-weight: var(--font-weight-bold);
	}
	.today-block {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	h3 {
		margin: 0 0 var(--space-1);
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
		font-weight: var(--font-weight-normal);
		letter-spacing: 0.02em;
	}
	.today-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 1.75rem;
		font-size: var(--font-size-sm);
	}
	.today-mark {
		width: 1rem;
		color: var(--color-subtle);
		text-align: center;
	}
	.today-row.done .today-mark {
		color: var(--color-fg);
	}
	.today-name {
		flex: 1;
		min-width: 0;
	}
	.today-count,
	.today-empty {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}
	.today-empty {
		margin: 0;
	}
	.today-dash {
		font-size: var(--font-size-sm);
	}
</style>
