<script lang="ts">
	import { Button, Icon, Sidebar } from '@ez/ui';
	import type { JourneyView } from './journey';

	let {
		open,
		view,
		onPick,
		onClose
	}: {
		open: boolean;
		/** The page showing now. */
		view: JourneyView;
		onPick: (view: JourneyView) => void;
		onClose: () => void;
	} = $props();

	const PAGES = [
		{ id: 'timeline', label: 'Timeline', icon: 'timeline' },
		{ id: 'photos', label: 'Photos', icon: 'photo' }
	] as const;
</script>

<!-- The shared drawer: it stays in the page and slides, so opening and closing animate. -->
<Sidebar {open} label="Pages" ariaHidden={!open} inert={!open} closeLabel="Close pages" {onClose}>
	<!-- Over the button that opened it, so the two trade places. -->
	<div class="drawer-close">
		<Button size="icon" ariaLabel="Close pages" onclick={onClose}><Icon name="x-mark" /></Button>
	</div>
	<nav class="drawer-pages">
		{#each PAGES as page (page.id)}
			<button
				type="button"
				aria-current={view === page.id ? 'page' : undefined}
				onclick={() => onPick(page.id)}
			>
				<Icon name={page.icon} />{page.label}
			</button>
		{/each}
	</nav>
</Sidebar>

<style>
	.drawer-close {
		position: absolute;
		top: max(var(--space-3), env(safe-area-inset-top));
		left: max(var(--space-3), env(safe-area-inset-left));
	}

	.drawer-close :global(svg) {
		width: 1.25rem;
		height: 1.25rem;
	}

	.drawer-pages {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.drawer-pages button {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 2.75rem;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.drawer-pages button:hover,
	.drawer-pages button[aria-current='page'] {
		background: var(--color-hover);
	}

	.drawer-pages button:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: -2px;
	}

	.drawer-pages :global(svg) {
		width: 18px;
		height: 18px;
		flex: none;
	}
</style>
