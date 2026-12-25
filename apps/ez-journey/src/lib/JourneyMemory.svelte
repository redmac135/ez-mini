<script lang="ts">
	import { findPhotoRefs } from '@ez/media';
	import JourneyPhoto from './JourneyPhoto.svelte';
	import type { JourneyEntry } from './journey';
	import { yearsAgo } from './journey/memories';

	let {
		entry,
		today,
		titled = false,
		onOpen = () => {}
	}: {
		entry: JourneyEntry;
		today: Date;
		/** Under an "On this day" heading, which it then doesn't repeat. */
		titled?: boolean;
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
	} = $props();

	let photo = $derived(findPhotoRefs(entry.text)[0] ?? null);
	let years = $derived(yearsAgo(entry, today));
	let line = $derived(
		entry.text
			.split('\n')
			.map((text) => text.trim())
			.find((text) => text && !text.startsWith('![')) ??
			photo?.caption ??
			''
	);
</script>

<button type="button" class="memory" onclick={(event) => onOpen(entry, event.currentTarget)}>
	{#if photo}<span class="memory-photo"
			><JourneyPhoto id={photo.id} caption={photo.caption} square /></span
		>{/if}
	<span class="memory-text">
		<span class="memory-when"
			>{titled ? '' : 'On this day · '}{years === 1 ? '1 year ago' : `${years} years ago`}</span
		>
		<span class="memory-line">{line}</span>
	</span>
</button>

<style>
	.memory {
		width: 100%;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2);
		border: 1px solid color-mix(in srgb, var(--color-fg) 13%, transparent);
		border-radius: var(--radius-1);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.memory:hover {
		background: color-mix(in srgb, var(--color-fg) 5%, var(--color-bg));
	}
	.memory-photo {
		width: 3rem;
		flex: none;
	}
	.memory-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.memory-when {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
	}
	.memory-line {
		overflow: hidden;
		font-size: var(--font-size-sm);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
