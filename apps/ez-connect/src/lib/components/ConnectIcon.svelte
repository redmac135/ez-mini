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
			| 'copy'
			| 'more'
			| 'sort'
			| 'check'
			| 'map'
			| 'pin-drop'
			| 'building'
			| 'person-add'
			| 'trash'
			| 'grip'
			| 'chevron-down'
			| 'tag';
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
		<path d="M4 7h16M4 12h16M4 17h16"></path>
	{:else if name === 'close'}
		<path d="M6 6l12 12M18 6L6 18"></path>
	{:else if name === 'more'}
		<circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none"></circle>
		<circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"></circle>
		<circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none"></circle>
	{:else if name === 'sort'}
		<path d="M8 19V5M5 8l3-3 3 3M16 5v14M13 16l3 3 3-3"></path>
	{:else if name === 'check'}
		<path d="M5 12.5l4.5 4.5L19 7"></path>
	{:else if name === 'map'}
		<path d="M9 4L4 6v14l5-2 6 2 5-2V4l-5 2-6-2zM9 4v14M15 6v14"></path>
	{:else if name === 'pin-drop'}
		<path d="M12 21s-6-5.5-6-11a6 6 0 0112 0c0 5.5-6 11-6 11z"></path><circle cx="12" cy="10" r="2"
		></circle>
	{:else if name === 'building'}
		<path d="M4 20V8h6v12M10 20V4h10v16M3 20h18M13 8h4M13 12h4M13 16h4"></path>
	{:else if name === 'person-add'}
		<circle cx="10" cy="8" r="3.5"></circle><path d="M3.5 20a6.5 6.5 0 0113 0M19 8v6M16 11h6"
		></path>
	{:else if name === 'trash'}
		<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"></path>
	{:else if name === 'grip'}
		<g fill="currentColor" stroke="none">
			<circle cx="9" cy="6" r="1.4"></circle><circle cx="15" cy="6" r="1.4"></circle>
			<circle cx="9" cy="12" r="1.4"></circle><circle cx="15" cy="12" r="1.4"></circle>
			<circle cx="9" cy="18" r="1.4"></circle><circle cx="15" cy="18" r="1.4"></circle>
		</g>
	{:else if name === 'chevron-down'}
		<path d="M6 9l6 6 6-6"></path>
	{:else if name === 'copy'}
		<rect x="8" y="8" width="11" height="11" rx="2"></rect>
		<path d="M5 15V6a1 1 0 011-1h9"></path>
	{:else if name === 'tag'}
		<path d="M3.5 12.5V4.5h8l9 9-8 8z"></path>
		<circle cx="8" cy="9" r="1.3" fill="currentColor" stroke="none"></circle>
	{/if}
</svg>
