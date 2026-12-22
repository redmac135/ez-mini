<script lang="ts">
	let {
		name,
		size = 20
	}: {
		name: 'menu' | 'more' | 'close' | 'fit' | 'plus' | 'check' | 'page' | 'map' | 'text';
		size?: number;
	} = $props();
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="1.6"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	{#if name === 'menu'}
		<path d="M4 7h16M4 12h16M4 17h16" />
	{:else if name === 'more'}
		<circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none" />
		<circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
		<circle cx="18" cy="12" r="1.2" fill="currentColor" stroke="none" />
	{:else if name === 'close'}
		<path d="M6 6l12 12M18 6L6 18" />
	{:else if name === 'fit'}
		<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
	{:else if name === 'plus'}
		<path d="M12 5v14M5 12h14" />
	{:else if name === 'check'}
		<path d="M5 12.5l4.5 4.5L19 7.5" />
	{:else if name === 'page'}
		<path d="M7 3.5h7l4 4V20.5H7z M14 3.5v4h4" />
	{:else if name === 'map'}
		<circle cx="6" cy="7" r="2" />
		<circle cx="17" cy="6" r="2" />
		<circle cx="12" cy="17" r="2" />
		<path d="M7.8 7.6l9 -1.2M7 8.8l4 6.4M16 7.8l-3.2 7.4" />
	{:else if name === 'text'}
		<path d="M5 6h14M5 10h14M5 14h9M5 18h11" />
	{/if}
</svg>
