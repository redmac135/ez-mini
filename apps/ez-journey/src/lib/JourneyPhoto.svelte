<script lang="ts">
	import { photoLibrary } from './journey/photos';

	let {
		id,
		caption = '',
		square = false
	}: { id: string; caption?: string; square?: boolean } = $props();

	let url = $state<string | null>(null);
	let missing = $state(false);
	// Saving an entry redraws its card with the same ids; only a different one loads again, so the
	// photo doesn't blink.
	const wanted = $derived(id);

	$effect(() => {
		const current = wanted;
		url = null;
		missing = false;
		void photoLibrary.url(current).then((next) => {
			if (current !== wanted) return;
			url = next;
			missing = !next;
		});
	});
</script>

<span
	class="photo"
	class:square
	class:missing
	data-photo-id={id}
	aria-label={missing ? 'Photo not on this device yet' : undefined}
>
	{#if url}<img src={url} alt={caption} loading="lazy" draggable="false" />{/if}
</span>

<style>
	.photo {
		display: block;
		width: 100%;
		overflow: hidden;
		border-radius: var(--radius-1);
		background: color-mix(in srgb, var(--color-fg) 6%, var(--color-bg));
	}
	.photo:not(.square) {
		min-height: 6rem;
	}
	.photo.square {
		aspect-ratio: 1 / 1;
	}
	img {
		display: block;
		width: 100%;
		height: 100%;
		max-height: 28rem;
		object-fit: cover;
	}
	.missing {
		aspect-ratio: 4 / 3;
	}
</style>
