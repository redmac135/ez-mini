<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import { findPhotoRefs } from '@ez/media';
	import JourneyPhoto from './JourneyPhoto.svelte';
	import type { JourneyEntry } from './journey';
	import { journeyDayLabel, journeyEntryDateKey } from './journey/navigation';

	let {
		entries = [],
		onOpen = () => {}
	}: {
		entries?: JourneyEntry[];
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
	} = $props();

	type Day = {
		key: string;
		label: string;
		photos: { id: string; caption: string; entry: JourneyEntry }[];
	};

	/** Every photo in every entry, newest day first. */
	const days = $derived.by(() => {
		const byDay = new SvelteMap<string, Day>();
		const sorted = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		for (const entry of sorted) {
			const refs = findPhotoRefs(entry.text);
			if (refs.length === 0) continue;
			const key = journeyEntryDateKey(entry.createdAt);
			const day = byDay.get(key) ?? { key, label: journeyDayLabel(key), photos: [] };
			for (const ref of refs) day.photos.push({ id: ref.id, caption: ref.caption, entry });
			byDay.set(key, day);
		}
		return [...byDay.values()].sort((a, b) => b.key.localeCompare(a.key));
	});
	const total = $derived(days.reduce((sum, day) => sum + day.photos.length, 0));
</script>

<section class="gallery" aria-label="Photos">
	<header class="gallery-header">
		<h1>Photos</h1>
		<span>{total}</span>
	</header>
	{#if total === 0}
		<p class="gallery-empty">Photos you add to entries show up here, by day.</p>
	{/if}
	{#each days as day (day.key)}
		<section class="gallery-day" data-date={day.key} aria-label={day.label}>
			<h2>{day.label}</h2>
			<div class="gallery-grid">
				{#each day.photos as photo, index (`${photo.id}-${index}`)}
					<button
						type="button"
						class="gallery-photo"
						aria-label={`Open the entry with ${photo.caption || 'this photo'}, ${day.label}`}
						onclick={(event) => onOpen(photo.entry, event.currentTarget)}
					>
						<JourneyPhoto id={photo.id} caption={photo.caption} square />
					</button>
				{/each}
			</div>
		</section>
	{/each}
</section>

<style>
	.gallery {
		display: flex;
		flex-direction: column;
	}
	.gallery-header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		padding-bottom: var(--space-2);
	}
	.gallery-header h1 {
		margin: 0;
		font-size: var(--font-size-lg);
		font-weight: var(--font-weight-bold);
	}
	.gallery-header span,
	.gallery-empty {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}
	.gallery-empty {
		margin: var(--space-3) 0 0;
		line-height: 1.5;
	}
	.gallery-day {
		padding-bottom: var(--space-4);
		scroll-margin-top: var(--bar-height, 0px);
	}
	/* The same date, in the same place, as on the timeline. */
	.gallery-day h2 {
		position: sticky;
		top: calc(var(--bar-height, 1px) - 1px);
		z-index: 1;
		display: flex;
		align-items: center;
		min-height: 2.5rem;
		margin: 0;
		background: var(--color-bg);
		font-size: var(--font-size-sm);
		font-weight: var(--font-weight-normal);
		line-height: 1.4;
	}
	/* Three across on a phone, four where there is room. */
	.gallery-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(30%, 9rem), 1fr));
		gap: 3px;
	}
	.gallery-photo {
		display: block;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
		scroll-margin-top: calc(var(--bar-height, 0px) + 3.25rem);
	}
	.gallery-photo:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: 2px;
	}
	.gallery-photo :global(.photo) {
		border-radius: 2px;
	}
</style>
