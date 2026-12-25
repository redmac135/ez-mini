<script lang="ts">
	let {
		src,
		alt,
		resolveImage
	}: {
		src: string;
		alt: string;
		resolveImage?: (src: string) => Promise<string | null> | string | null;
	} = $props();

	let url = $state<string | null>(null);
	/** The page is read again after each change; only a different picture loads again. */
	const wanted = $derived(src);

	$effect(() => {
		const current = wanted;
		url = null;
		Promise.resolve(resolveImage?.(current) ?? null)
			.then((next) => {
				if (current === wanted) url = next;
			})
			.catch(() => {});
	});
</script>

<span class="image-frame"><img src={url} data-src={src} {alt} draggable="false" /></span>

<style>
	.image-frame,
	img {
		display: block;
	}

	img {
		max-width: 100%;
		max-height: 70vh;
		border-radius: var(--radius-1);
		background: var(--color-code);
	}

	img:not([src]) {
		width: 100%;
		aspect-ratio: 4 / 3;
	}
</style>
