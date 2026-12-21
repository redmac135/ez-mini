<script lang="ts">
	let {
		name,
		size = 20,
		filled = false
	}: {
		name:
			| 'back'
			| 'forward'
			| 'search'
			| 'plus'
			| 'edit'
			| 'pin'
			| 'people'
			| 'message'
			| 'menu'
			| 'close'
			| 'copy';
		size?: number;
		filled?: boolean;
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
	{#if name === 'back'}
		<path d="M15 5l-7 7 7 7"></path>
	{:else if name === 'forward'}
		<path d="M9 5l7 7-7 7"></path>
	{:else if name === 'search'}
		<circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4.5 4.5"></path>
	{:else if name === 'plus'}
		<path d="M12 5v14M5 12h14"></path>
	{:else if name === 'edit'}
		<path d="M4 20h4L19 9l-4-4L4 16v4z"></path>
	{:else if name === 'pin'}
		<path d="M9 4h6l-1 6 3 3H7l3-3-1-6z" fill={filled ? 'currentColor' : 'none'}></path>
		<path d="M12 13v7"></path>
	{:else if name === 'people'}
		<circle cx="9" cy="8" r="3"></circle><path d="M3.5 19a5.5 5.5 0 0111 0"></path>
		<circle cx="17" cy="9" r="2.5"></circle><path d="M15.5 14.3a4.5 4.5 0 015.5 4.4"></path>
	{:else if name === 'message'}
		<path d="M4 6h16v10H9l-5 4V6z"></path>
	{:else if name === 'menu'}
		<circle cx="6" cy="12" r="1.2" fill="currentColor"></circle>
		<circle cx="12" cy="12" r="1.2" fill="currentColor"></circle>
		<circle cx="18" cy="12" r="1.2" fill="currentColor"></circle>
	{:else if name === 'close'}
		<path d="M6 6l12 12M18 6L6 18"></path>
	{:else if name === 'copy'}
		<rect x="8" y="8" width="11" height="11" rx="2"></rect>
		<path d="M5 15V6a1 1 0 011-1h9"></path>
	{/if}
</svg>
