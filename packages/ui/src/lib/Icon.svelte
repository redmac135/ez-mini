<script lang="ts">
	export let name:
		| 'archive-box'
		| 'bars-3'
		| 'book-open'
		| 'calendar'
		| 'calendar-days'
		| 'check'
		| 'chevron-left'
		| 'clock'
		| 'chevron-right'
		| 'arrow-left'
		| 'copy'
		| 'folder'
		| 'folder-plus'
		| 'globe'
		| 'info'
		| 'link'
		| 'users'
		| 'ellipsis-horizontal'
		| 'export'
		| 'share'
		| 'edit'
		| 'delete'
		| 'plus'
		| 'search'
		| 'magnifying-glass'
		| 'map-pin'
		| 'photo'
		| 'photo-plus'
		| 'timeline'
		| 'x-mark';
</script>

{#if name === 'archive-box'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M4 8h16v11H4V8zm2-4h12l2 4H4l2-4zm6 7v5m0 0l-2-2m2 2l2-2"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'bars-3'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M3.75 5.25h16.5m-16.5 6h16.5m-16.5 6h16.5"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-width="1.5"
		></path>
	</svg>
{:else if name === 'book-open'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 6.2C10 4.8 7 4.4 3.5 4.8v13.4c3.5-.4 6.5 0 8.5 1.4 2-1.4 5-1.8 8.5-1.4V4.8C17 4.4 14 4.8 12 6.2zm0 0v13.4"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'calendar' || name === 'calendar-days'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M7 3v4m10-4v4M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1zm3 7h2m4 0h2m-8 4h2m4 0h2"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'clock'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM12 7.5V12l3 2"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'map-pin'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 21s-6.5-5.9-6.5-11.2a6.5 6.5 0 0113 0C18.5 15.1 12 21 12 21zm0-8.7a2.4 2.4 0 100-4.8 2.4 2.4 0 000 4.8z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'photo'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M6 5h12a2 2 0 012 2v10a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2zM20 16l-4-4-8 7M9 11.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'timeline'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M10 6.5h10M10 12h10M10 17.5h10M5 7.5a1 1 0 100-2 1 1 0 000 2zM5 13a1 1 0 100-2 1 1 0 000 2zM5 18.5a1 1 0 100-2 1 1 0 000 2z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'photo-plus'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M13.5 5H6a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2v-6.5M20 16l-4-4-8 7M9 11.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM18.5 2.5v6m-3-3h6"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'check'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M4.5 12.75l4.5 4.5 10.5-10.5"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'arrow-left'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M10.5 19.5L3 12l7.5-7.5M3 12h18"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'copy'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M15.75 17.25v3a.75.75 0 01-.75.75H4.5a.75.75 0 01-.75-.75V8.25a.75.75 0 01.75-.75h3"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
		<path
			d="M9 3.75h10.5a.75.75 0 01.75.75v10.5a.75.75 0 01-.75.75H9a.75.75 0 01-.75-.75V4.5A.75.75 0 019 3.75z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'folder'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M2.25 12.75V6a1.5 1.5 0 011.5-1.5h4.88a1.5 1.5 0 011.06.44l1.62 1.62a1.5 1.5 0 001.06.44h7.88a1.5 1.5 0 011.5 1.5v9.75a1.5 1.5 0 01-1.5 1.5H3.75a1.5 1.5 0 01-1.5-1.5v-5.25z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'folder-plus'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 10.5v6m3-3H9"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
		<path
			d="M2.25 12.75V6a1.5 1.5 0 011.5-1.5h4.88a1.5 1.5 0 011.06.44l1.62 1.62a1.5 1.5 0 001.06.44h7.88a1.5 1.5 0 011.5 1.5v9.75a1.5 1.5 0 01-1.5 1.5H3.75a1.5 1.5 0 01-1.5-1.5v-5.25z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'globe'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 21a9 9 0 100-18 9 9 0 000 18z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
		<path
			d="M3.6 9h16.8M3.6 15h16.8"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
		<path
			d="M12 3a14.25 14.25 0 010 18M12 3a14.25 14.25 0 000 18"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'info'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM12 11v5M12 7.9v.1"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'link'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M13.19 8.69a4.5 4.5 0 011.24 7.24l-3 3a4.5 4.5 0 01-6.36-6.36l1.76-1.76"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
		<path
			d="M10.81 15.31a4.5 4.5 0 01-1.24-7.24l3-3a4.5 4.5 0 016.36 6.36l-1.76 1.76"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'users'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M15 19.13a9.38 9.38 0 002.63.37 9.34 9.34 0 004.12-.95 4.13 4.13 0 00-7.53-2.49M15 19.13v-.01c0-1.11-.29-2.16-.78-3.07M15 19.13v.1A12.3 12.3 0 018.62 21c-2.33 0-4.51-.64-6.37-1.77v-.11a6.38 6.38 0 0111.96-3.08"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
		<path
			d="M12 6.38a3.38 3.38 0 11-6.75 0 3.38 3.38 0 016.75 0zM20.25 8.63a2.63 2.63 0 11-5.25 0 2.63 2.63 0 015.25 0z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'chevron-left'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M15.75 19.5L8.25 12l7.5-7.5"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'chevron-right'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M8.25 4.5l7.5 7.5-7.5 7.5"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'ellipsis-horizontal'}
	<svg viewBox="0 0 20 20" aria-hidden="true">
		<path
			d="M6 10a2 2 0 11-4 0 2 2 0 014 0zm6 0a2 2 0 11-4 0 2 2 0 014 0zm6 0a2 2 0 11-4 0 2 2 0 014 0z"
			fill="currentColor"
		></path>
	</svg>
{:else if name === 'export' || name === 'share'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d={name === 'share'
				? 'M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186a2.25 2.25 0 0 1 0 2.186m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314M21 4.5a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 0 1 4.5 0Zm0 15a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 0 1 4.5 0Z'
				: 'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M7.5 12l4.5 4.5m0 0 4.5-4.5M12 16.5V3'}
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.5"
		></path>
	</svg>
{:else if name === 'edit'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M16.862 4.487l2.651 2.651M4.5 19.5l4.067-.813L19.513 7.74a1.875 1.875 0 00-2.652-2.652L5.915 16.034 4.5 19.5z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'magnifying-glass'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<circle cx="10.8" cy="10.8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.7"
		></circle>
		<path
			d="M15.5 15.5L20 20"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'plus'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M12 4.5v15m7.5-7.5h-15"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-width="1.6"
		></path>
	</svg>
{:else if name === 'search'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M20.25 20.25l-4.5-4.5m2.25-5.25a7.5 7.5 0 11-15 0 7.5 7.5 0 0115 0z"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else if name === 'delete'}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M4 7h16M9 7V4h6v3m-8 0l1 13h8l1-13M10 11v5m4-5v5"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-linejoin="round"
			stroke-width="1.7"
		></path>
	</svg>
{:else}
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path
			d="M6 6l12 12M18 6L6 18"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-width="1.5"
		></path>
	</svg>
{/if}

<style>
	svg {
		display: block;
		width: 1rem;
		height: 1rem;
	}
</style>
