<script lang="ts">
	import '@ez/design/tokens.css';
	import '@ez/design/roboto-mono.css';
	import robotoMonoLatin from '@ez/design/fonts/roboto-mono-latin.woff2?url';
	import '$lib/components/distance.css';

	let { children } = $props();
</script>

<svelte:head>
	<!-- Asked for with the page itself, so text is first drawn in its own font. -->
	<link rel="preload" href={robotoMonoLatin} as="font" type="font/woff2" crossorigin="anonymous" />
</svelte:head>

{@render children()}

<style>
	:global(body) {
		margin: 0;
		font-family: var(--font-family-mono);
	}
</style>
