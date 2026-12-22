<script lang="ts" module>
	export type ConnectView = 'contacts' | 'map';
</script>

<script lang="ts">
	import { sameTag, type TagCount } from '../connect/tags.ts';
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		open,
		view,
		contactCount,
		cityCount,
		tags = [],
		tag = null,
		onPick,
		onPickTag,
		onClose
	}: {
		open: boolean;
		view: ConnectView;
		contactCount: number;
		cityCount: number | null;
		/** Every tag in use, most used first. */
		tags?: TagCount[];
		/** The tag the list and map are showing, if any. */
		tag?: string | null;
		onPick: (view: ConnectView) => void;
		/** Shows only people with this tag; null shows everyone. */
		onPickTag?: (tag: string | null) => void;
		onClose: () => void;
	} = $props();
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape' && open) onClose();
	}}
/>

{#if open}
	<button type="button" class="scrim" aria-label="Close views" tabindex="-1" onclick={onClose}
	></button>
{/if}
<aside class="panel" class:open aria-label="Views" aria-hidden={!open} inert={!open}>
	<button type="button" class="ec-icon-button" aria-label="Close views" onclick={onClose}>
		<ConnectIcon name="close" />
	</button>
	<nav aria-label="Views">
		<button
			type="button"
			class="view"
			aria-current={view === 'contacts' ? 'page' : undefined}
			onclick={() => onPick('contacts')}
		>
			<ConnectIcon name="people" size={18} />
			<span class="grow">Contacts</span>
			<span class="count">{contactCount}</span>
		</button>
		<button
			type="button"
			class="view"
			aria-current={view === 'map' ? 'page' : undefined}
			onclick={() => onPick('map')}
		>
			<ConnectIcon name="map" size={18} />
			<span class="grow">Map</span>
			{#if cityCount !== null}
				<span class="count">{cityCount} {cityCount === 1 ? 'city' : 'cities'}</span>
			{/if}
		</button>
	</nav>
	{#if tags.length && onPickTag}
		<h2 class="tags-label">Tags</h2>
		<div class="tags" role="radiogroup" aria-label="Show people tagged">
			{#each tags as item (item.name)}
				{@const on = tag !== null && sameTag(tag, item.name)}
				<button
					type="button"
					role="radio"
					class="view"
					aria-checked={on}
					onclick={() => onPickTag?.(on ? null : item.name)}
				>
					<ConnectIcon name="tag" size={18} />
					<span class="grow">{item.name}</span>
					<span class="count">{item.count}</span>
				</button>
			{/each}
		</div>
	{/if}
	<p class="credit">
		City data from <a href="https://www.geonames.org/" target="_blank" rel="noopener external"
			>GeoNames</a
		>, CC BY 4.0
	</p>
</aside>

<style>
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 24;
		border: 0;
		background: var(--color-scrim);
		cursor: default;
	}

	.panel {
		position: fixed;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 25;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		width: min(18rem, 82vw);
		padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-2) var(--space-4);
		border-right: 1px solid var(--color-border);
		background: var(--color-bg);
		transform: translateX(-100%);
		transition: transform var(--duration-normal, 0.2s) var(--ease-standard, ease);
	}

	.panel.open {
		transform: translateX(0);
	}

	nav {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: var(--space-5);
		padding: 0 var(--space-2);
	}

	.view {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 3rem;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.view:hover,
	.view[aria-current='page'],
	.view[aria-checked='true'] {
		background: var(--color-hover);
	}

	.credit {
		margin: auto 0 0;
		padding: var(--space-4) var(--space-4) 0;
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
	}

	.credit a {
		color: inherit;
	}

	.tags-label {
		margin: var(--space-5) 0 0;
		padding: var(--space-3) var(--space-5) var(--space-2);
		border-top: 1px solid var(--color-border);
		color: var(--color-subtle);
		font-size: var(--font-size-2xs);
		font-weight: var(--font-weight-normal);
		letter-spacing: var(--letter-spacing-count);
		text-transform: uppercase;
	}

	.tags {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-height: 0;
		overflow-y: auto;
		padding: 0 var(--space-2);
	}

	.grow {
		flex: 1;
	}

	.count {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}
</style>
