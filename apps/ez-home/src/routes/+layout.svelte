<script lang="ts">
	import '@ez/design/tokens.css';
	let { children } = $props();
</script>

<main>
	{@render children()}
</main>

<style>
	:global(body) {
		margin: 0;
		background: var(--color-bg);
		color: var(--color-fg);
		font-family: var(--font-family-mono);
		line-height: 1.6;
	}

	:global(a) {
		color: inherit;
	}

	main {
		box-sizing: border-box;
		max-width: 40rem;
		margin: 0 auto;
		padding: 4rem 1.5rem 3rem;
	}
</style>
