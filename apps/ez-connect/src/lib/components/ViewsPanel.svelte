<script lang="ts" module>
	export type ConnectView = 'contacts' | 'map';
</script>

<script lang="ts">
	import ConnectIcon from './ConnectIcon.svelte';

	let {
		open,
		view,
		contactCount,
		cityCount,
		onPick,
		onClose
	}: {
		open: boolean;
		view: ConnectView;
		contactCount: number;
		cityCount: number | null;
		onPick: (view: ConnectView) => void;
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
	.view[aria-current='page'] {
		background: var(--color-hover);
	}

	.grow {
		flex: 1;
	}

	.count {
		color: var(--color-subtle);
		font-size: var(--font-size-sm);
	}
</style>
