<script lang="ts">
	import '@ez/design/tokens.css';
	import '$lib/components/connect.css';

	let { children } = $props();
</script>

{@render children()}

<style>
	:global(body) {
		margin: 0;
	}
</style>
