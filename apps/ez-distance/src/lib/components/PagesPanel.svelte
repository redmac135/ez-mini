<script lang="ts">
	import type { StoredPage } from '../distance/types.ts';
	import DistanceIcon from './DistanceIcon.svelte';

	let {
		open,
		pages,
		activeId,
		counts,
		onPick,
		onNew,
		onClose
	}: {
		open: boolean;
		pages: StoredPage[];
		activeId: string | null;
		/** How many people each page has, by page id. */
		counts: Map<string, number>;
		onPick: (id: string) => void;
		onNew: () => void;
		onClose: () => void;
	} = $props();
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape' && open) onClose();
	}}
/>

{#if open}
	<button type="button" class="scrim" aria-label="Close pages" tabindex="-1" onclick={onClose}
	></button>
{/if}
<aside class="panel" class:open aria-label="Pages" aria-hidden={!open} inert={!open}>
	<div class="head">
		<button type="button" class="dt-icon-button" aria-label="Close pages" onclick={onClose}>
			<DistanceIcon name="close" />
		</button>
		<button type="button" class="dt-icon-button" aria-label="New page" onclick={onNew}>
			<DistanceIcon name="plus" />
		</button>
	</div>
	<nav aria-label="Pages">
		{#each pages as page (page.id)}
			<button
				type="button"
				class="page"
				aria-current={page.id === activeId ? 'page' : undefined}
				onclick={() => onPick(page.id)}
			>
				<DistanceIcon name="page" size={18} />
				<span class="grow">{page.data.name}</span>
				<span class="count">{counts.get(page.id) ?? 0}</span>
			</button>
		{/each}
	</nav>
</aside>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 20;
		border: 0;
		background: var(--color-scrim);
	}

	.panel {
		position: fixed;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 21;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		box-sizing: border-box;
		width: min(18rem, 85vw);
		padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-2) var(--space-4);
		border-right: 1px solid var(--color-border);
		background: var(--dt-surface);
		color: var(--color-fg);
		transform: translateX(-100%);
		visibility: hidden;
		transition:
			transform var(--duration-slow, 0.22s) var(--ease-standard, ease),
			visibility 0s linear var(--duration-slow, 0.22s);
	}

	.panel.open {
		transform: none;
		visibility: visible;
		transition: transform var(--duration-slow, 0.22s) var(--ease-standard, ease);
	}

	@media (prefers-reduced-motion: reduce) {
		.panel,
		.panel.open {
			transition: none;
		}
	}

	.head {
		display: flex;
		justify-content: space-between;
	}

	nav {
		display: flex;
		flex-direction: column;
		overflow-y: auto;
	}

	.page {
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
		font-size: var(--font-size-md);
		text-align: left;
		cursor: pointer;
	}

	.page:hover,
	.page[aria-current='page'] {
		background: var(--color-hover);
	}

	.grow {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.count {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}
</style>
