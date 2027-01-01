<script lang="ts">
	import '@ez/design/tokens.css';
	import '@ez/design/roboto-mono.css';

	let { children } = $props();
</script>

{@render children()}

<style>
	:global(body) {
		margin: 0;
	}
</style>
