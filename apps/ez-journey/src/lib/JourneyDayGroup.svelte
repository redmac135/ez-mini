<script lang="ts">
	import JourneyEntryCard from './JourneyEntryCard.svelte';
	import JourneyEntrySwipe from './JourneyEntrySwipe.svelte';
	import JourneyLogRow from './JourneyLogRow.svelte';
	import type { JourneyEntry, TimelineItem } from './journey';

	let {
		label,
		date,
		items,
		onOpen = () => {},
		onDelete = () => {},
		onWriteFor = () => {}
	}: {
		label: string;
		/** `YYYY-MM-DD`, for jumping to the day. */
		date: string;
		items: TimelineItem[];
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
		/** The trash icon behind an entry that was swiped; the page asks before it deletes. */
		onDelete?: (entry: JourneyEntry) => void;
		/** Starts a new entry for this day; offered when the day has nothing on it. */
		onWriteFor?: (day: string) => void;
	} = $props();
</script>

<section class="day-group" data-date={date} aria-label={label}>
	<h2 class="day-heading"><span class="day-dot" aria-hidden="true"></span>{label}</h2>
	{#if items.length === 0}
		<div class="day-empty">
			<span>Nothing written this day</span>
			<button type="button" onclick={() => onWriteFor(date)}>Add entry</button>
		</div>
	{/if}
	<ol class="day-entries">
		{#each items as item (item.kind === 'entry' ? item.entry.id : item.log.id)}
			<li>
				{#if item.kind === 'entry'}
					<JourneyEntrySwipe onDelete={() => onDelete(item.entry)}>
						<JourneyEntryCard entry={item.entry} {onOpen} />
					</JourneyEntrySwipe>
				{:else}<JourneyLogRow item={item.log} />{/if}
			</li>
		{/each}
	</ol>
</section>

<style>
	.day-empty {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-1);
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}

	.day-empty button {
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		cursor: pointer;
	}

	.day-group {
		position: relative;
		padding-bottom: var(--space-5);
		/* Jumping to a day puts it right under the top bar. */
		scroll-margin-top: var(--bar-height, 0px);
	}

	.day-heading {
		position: sticky;
		/* A pixel under the bar, so nothing shows between the two on a zoomed screen. */
		top: calc(var(--bar-height, 1px) - 1px);
		z-index: 1;
		display: flex;
		align-items: center;
		min-height: 2.5rem;
		margin: 0 0 var(--space-2) calc(-1 * var(--space-5));
		padding: var(--space-2) 0 var(--space-2) var(--space-5);
		background: var(--color-bg);
		color: var(--color-fg);
		font-size: var(--font-size-sm);
		font-weight: var(--font-weight-medium);
		line-height: 1.4;
	}

	.day-dot {
		position: absolute;
		top: 50%;
		left: 0.05rem;
		width: 0.62rem;
		height: 0.62rem;
		border: 1px solid var(--color-border);
		border-radius: 50%;
		background: var(--color-bg);
		transform: translateY(-50%);
	}

	:global(body[data-theme='light']) .day-dot {
		background: var(--color-border);
	}

	.day-entries {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}
</style>
