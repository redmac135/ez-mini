<script lang="ts">
	export let open = false;
	export let label = 'Navigation';
	export let mobileFullScreen = false;
	export let inert = false;
	export let ariaHidden = false;
	/**
	 * Give this to have the drawer bring its own scrim: it fades in with the slide, closes the
	 * drawer when pressed and on Escape. Leave it out when the page draws its own.
	 */
	export let onClose: (() => void) | undefined = undefined;
	export let closeLabel = 'Close';

	function handleKeydown(event: KeyboardEvent) {
		if (open && onClose && event.key === 'Escape') onClose();
	}
</script>

<svelte:window on:keydown={handleKeydown} />

{#if onClose}
	<button
		type="button"
		class="sidebar-scrim"
		class:open
		aria-label={closeLabel}
		aria-hidden={!open}
		tabindex="-1"
		on:click={onClose}
	></button>
{/if}

<aside
	class:open
	class:mobileFullScreen
	class="sidebar"
	aria-label={label}
	aria-hidden={ariaHidden}
	{inert}
>
	<slot />
</aside>

<style>
	.sidebar {
		position: fixed;
		top: 0;
		left: 0;
		bottom: 0;
		z-index: 25;
		width: min(18rem, 82vw);
		padding: calc(var(--space-8) + var(--space-1) + env(safe-area-inset-top)) var(--space-4)
			max(var(--space-4), env(safe-area-inset-bottom))
			max(var(--space-4), env(safe-area-inset-left));
		box-sizing: border-box;
		background-color: var(--color-panel);
		color: var(--color-fg);
		border-right: 1px solid var(--color-border);
		transform: translateX(-100%);
		transition:
			transform var(--duration-normal) var(--ease-standard),
			var(--theme-transition);
	}

	.sidebar.open {
		transform: translateX(0);
	}

	.sidebar-scrim {
		position: fixed;
		inset: 0;
		z-index: 24;
		padding: 0;
		border: 0;
		background-color: var(--color-scrim);
		opacity: 0;
		visibility: hidden;
		pointer-events: none;
		transition:
			opacity var(--duration-normal) var(--ease-standard),
			visibility 0s linear var(--duration-normal);
	}

	.sidebar-scrim.open {
		opacity: 1;
		visibility: visible;
		pointer-events: auto;
		transition: opacity var(--duration-normal) var(--ease-standard);
	}

	@media (max-width: 720px) {
		.sidebar.mobileFullScreen {
			width: 100vw;
		}
	}
</style>
