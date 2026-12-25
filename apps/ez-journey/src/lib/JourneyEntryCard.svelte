<script lang="ts">
	import { onMount } from 'svelte';
	import { Rendered } from '@ez/editor';
	import { splitPhotoText } from '@ez/media';
	import JourneyPhoto from './JourneyPhoto.svelte';
	import type { JourneyEntry } from './journey';
	import { cutHeight } from './journey/entry-cut';
	import { journeyDateKey } from './journey/navigation';

	let {
		entry,
		onOpen = () => {}
	}: {
		entry: JourneyEntry;
		onOpen?: (entry: JourneyEntry, source: HTMLElement) => void;
	} = $props();

	const timeFormat = new Intl.DateTimeFormat(undefined, {
		hour: 'numeric',
		minute: '2-digit'
	});
	const writtenFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

	let source: HTMLButtonElement;
	let createdAt = $derived(new Date(entry.createdAt));
	let writtenAt = $derived(entry.writtenAt ? new Date(entry.writtenAt) : null);
	/** Empty when it has no time: it was taken off, or it is for a day it wasn't written on. */
	let time = $derived(entry.timeSet || !writtenAt ? timeFormat.format(createdAt) : '');
	let meta = $derived(
		[
			time,
			writtenAt && journeyDateKey(writtenAt) !== journeyDateKey(createdAt)
				? `written ${writtenFormat.format(writtenAt)}`
				: '',
			entry.place ?? ''
		]
			.filter(Boolean)
			.join(' · ')
	);
	/** Text runs, with photos that sit next to each other gathered into one grid. */
	let blocks = $derived.by(() => {
		const result: Array<
			{ type: 'text'; text: string } | { type: 'photos'; photos: { id: string; caption: string }[] }
		> = [];
		for (const part of splitPhotoText(entry.text)) {
			const last = result.at(-1);
			if (part.type === 'text') result.push(part);
			else if (last?.type === 'photos') last.photos.push(part);
			else result.push({ type: 'photos', photos: [part] });
		}
		return result;
	});

	let whole: HTMLElement;
	/** How much of a long entry shows, or null for all of it. */
	let shownHeight = $state<number | null>(null);

	// Photos arrive late and the window changes, so the entry is measured whenever it changes size.
	onMount(() => {
		const observer = new ResizeObserver(() => {
			const { top, height } = whole.getBoundingClientRect();
			const boxes = (selector: string) =>
				[...whole.querySelectorAll(selector)].map((element) => {
					const box = element.getBoundingClientRect();
					return { top: box.top - top, bottom: box.bottom - top };
				});
			shownHeight = cutHeight(height, boxes('[data-photo-id]'), boxes('[data-line]:not(.blank)'));
		});
		observer.observe(whole);
		return () => observer.disconnect();
	});
</script>

<button
	bind:this={source}
	type="button"
	class="entry-card"
	data-entry-id={entry.id}
	aria-label={time ? `Open journal entry from ${time}` : 'Open journal entry'}
	onclick={() => onOpen(entry, source)}
>
	{#if meta}<time class="entry-time" datetime={entry.createdAt}>{meta}</time>{/if}
	<div
		class="entry-body"
		class:cut={shownHeight !== null}
		style:max-height={shownHeight === null ? null : `${shownHeight}px`}
	>
		<div class="entry-whole" bind:this={whole}>
			{#each blocks as block, index (index)}
				{#if block.type === 'text'}
					<Rendered text={block.text} links={false} />
				{:else}
					<span class="entry-photos" style={`--columns: ${Math.min(block.photos.length, 3)}`}>
						{#each block.photos as photo (photo.id)}
							<JourneyPhoto
								id={photo.id}
								caption={photo.caption}
								square={block.photos.length > 1}
							/>
						{/each}
					</span>
					{#if block.photos.length === 1 && block.photos[0].caption}
						<span class="entry-caption">{block.photos[0].caption}</span>
					{/if}
				{/if}
			{/each}
		</div>
	</div>
</button>

<style>
	.entry-card {
		/* Clear of the top bar and the day's date, which both stay in place. */
		scroll-margin-top: calc(var(--bar-height, 0px) + 3.25rem);
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid color-mix(in srgb, var(--color-fg) 13%, transparent);
		border-radius: var(--radius-1);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
		transition:
			background-color var(--duration-normal) var(--ease-standard),
			border-color var(--duration-normal) var(--ease-standard);
	}

	.entry-card:hover {
		border-color: color-mix(in srgb, var(--color-fg) 24%, transparent);
		background: color-mix(in srgb, var(--color-fg) 5%, var(--color-bg));
	}

	.entry-card:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: 2px;
	}

	.entry-time {
		color: var(--color-subtle);
		font-size: var(--font-size-xs);
		line-height: 1.3;
	}

	.entry-body.cut {
		overflow: hidden;
		-webkit-mask-image: linear-gradient(#000 calc(100% - 6rem), transparent);
		mask-image: linear-gradient(#000 calc(100% - 6rem), transparent);
	}

	.entry-whole {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.entry-photos {
		display: grid;
		grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
		gap: var(--space-1);
	}

	.entry-caption {
		color: var(--color-muted);
		font-size: var(--font-size-sm);
		line-height: 1.5;
	}
</style>
