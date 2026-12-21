<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import { findPhotoRefs } from '@ez/media';
	import JourneyPhoto from './JourneyPhoto.svelte';
	import type { JourneyEntry } from './journey';
	import { journeyDateKey } from './journey/navigation';

	let {
		entries = [],
		columns = 3,
		onOpen = () => {}
	}: {
		entries?: JourneyEntry[];
		columns?: number;
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
	} = $props();

	const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
	const dayFormat = new Intl.DateTimeFormat(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric'
	});

	type Day = {
		key: string;
		label: string;
		photos: { id: string; caption: string; entry: JourneyEntry }[];
	};

	/** Every photo in every entry, newest day first, grouped by month and then by day. */
	const months = $derived.by(() => {
		const days = new SvelteMap<string, Day>();
		const sorted = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		for (const entry of sorted) {
			const refs = findPhotoRefs(entry.text);
			if (refs.length === 0) continue;
			const date = new Date(entry.createdAt);
			const key = journeyDateKey(date);
			const day = days.get(key) ?? { key, label: dayFormat.format(date), photos: [] };
			for (const ref of refs) day.photos.push({ id: ref.id, caption: ref.caption, entry });
			days.set(key, day);
		}
		const grouped: { key: string; label: string; days: Day[] }[] = [];
		for (const day of [...days.values()].sort((a, b) => b.key.localeCompare(a.key))) {
			const monthKey = day.key.slice(0, 7);
			let month = grouped.at(-1);
			if (!month || month.key !== monthKey) {
				month = {
					key: monthKey,
					label: monthFormat.format(new Date(`${day.key}T12:00:00`)),
					days: []
				};
				grouped.push(month);
			}
			month.days.push(day);
		}
		return grouped;
	});
	const total = $derived(
		months.reduce((sum, month) => sum + month.days.reduce((n, day) => n + day.photos.length, 0), 0)
	);
</script>

<section class="gallery" aria-label="Photos">
	<header class="gallery-header">
		<h2>Photos</h2>
		<span>{total}</span>
	</header>
	{#if total === 0}
		<p class="gallery-empty">Photos you add to entries show up here, by day.</p>
	{/if}
	{#each months as month (month.key)}
		<h3 class="gallery-month">{month.label}</h3>
		{#each month.days as day (day.key)}
			<div class="gallery-day">{day.label}</div>
			<div class="gallery-grid" style={`--columns: ${columns}`}>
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
		{/each}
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
	}
	.gallery-header h2 {
		margin: 0;
		font-size: var(--font-size-md);
		font-weight: var(--font-weight-bold);
	}
	.gallery-header span,
	.gallery-day,
	.gallery-empty {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}
	.gallery-empty {
		margin: var(--space-3) 0 0;
		line-height: 1.5;
	}
	.gallery-month {
		margin: var(--space-4) 0 0;
		font-size: var(--font-size-sm);
		font-weight: var(--font-weight-bold);
	}
	.gallery-day {
		padding: var(--space-3) 0 var(--space-1);
	}
	.gallery-grid {
		display: grid;
		grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
		gap: 3px;
	}
	.gallery-photo {
		display: block;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}
	.gallery-photo:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: 2px;
	}
	.gallery-photo :global(.photo) {
		border-radius: 2px;
	}
</style>
