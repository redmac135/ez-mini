<script lang="ts">
	import { FloatingMenu } from '@ez/ui';
	import type { Snippet } from 'svelte';
	import { CONTACT_SORTS, type ContactSort } from '../connect/model.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		viewsOpen = false,
		sort,
		onViews,
		onSearch,
		onSort,
		menu
	}: {
		viewsOpen?: boolean;
		/** Shows the sort button when set; the map has no sort. */
		sort?: ContactSort;
		onViews: () => void;
		onSearch: () => void;
		onSort?: (sort: ContactSort) => void;
		/** The ⋯ menu button and its menu. */
		menu?: Snippet;
	} = $props();

	let sortOpen = $state(false);
</script>

<header class="top-bar">
	<button
		type="button"
		class="ec-icon-button"
		aria-label="Open views"
		aria-expanded={viewsOpen}
		onclick={onViews}
	>
		<ConnectIcon name="menu" />
	</button>
	<div class="actions">
		<button type="button" class="ec-icon-button" aria-label="Search contacts" onclick={onSearch}>
			<ConnectIcon name="search" />
		</button>
		{#if sort && onSort}
			<div class="anchor">
				<button
					type="button"
					class="ec-icon-button"
					class:active={sortOpen}
					aria-label="Sort contacts"
					aria-haspopup="menu"
					aria-expanded={sortOpen}
					onclick={() => (sortOpen = !sortOpen)}
				>
					<ConnectIcon name="sort" />
				</button>
				{#if sortOpen}
					<FloatingMenu label="Sort by" onDismiss={() => (sortOpen = false)}>
						<div class="menu-heading">Sort by</div>
						{#each CONTACT_SORTS as option (option.id)}
							<button
								type="button"
								role="menuitemradio"
								class="sort-option"
								aria-checked={sort === option.id}
								onclick={() => {
									sortOpen = false;
									onSort(option.id);
								}}
							>
								<span>{option.label}</span>
								{#if sort === option.id}<ConnectIcon name="check" size={16} />{/if}
							</button>
						{/each}
					</FloatingMenu>
				{/if}
			</div>
		{/if}
		{@render menu?.()}
	</div>
</header>

<style>
	.top-bar {
		position: sticky;
		top: 0;
		z-index: 6;
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: calc(3.5rem + env(safe-area-inset-top));
		padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-2) var(--space-1);
		background: var(--color-bg);
	}

	.actions {
		display: flex;
		align-items: center;
		gap: 2px;
	}

	.anchor {
		position: relative;
	}

	.active {
		background: var(--color-hover);
	}

	.menu-heading {
		padding: var(--space-2) var(--space-3) var(--space-1);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.sort-option {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		min-width: 12rem;
		min-height: 2.75rem;
	}
</style>
