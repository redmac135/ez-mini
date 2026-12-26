<script lang="ts">
	import { watchForUpdate } from '@ez/pwa/client';
	import { onMount } from 'svelte';
	import Button from './Button.svelte';

	interface Props {
		/** The app's name, the same as in its service worker. */
		app: string;
		/**
		 * Saves what the page holds and says whether reloading now would lose anything. An open
		 * dialog is already taken for unsaved, so this is for what is typed outside one.
		 */
		readyToReload?: () => boolean | Promise<boolean>;
		/** The server no longer serves this version, so the new one is looked for at once. */
		required?: boolean;
	}

	let { app, readyToReload = () => true, required = false }: Props = $props();

	let updateReady = $state(false);
	let refused = $state(false);
	let watcher = $state.raw<ReturnType<typeof watchForUpdate> | null>(null);

	onMount(() => {
		// Missing in private windows of some browsers, where the app isn't kept on the device.
		if (!navigator.serviceWorker) return;
		watcher = watchForUpdate(navigator.serviceWorker, {
			app,
			readyToReload: () => readyToReload(),
			updateReady: () => (updateReady = true)
		});
		return watcher.stop;
	});

	$effect(() => {
		if (required) watcher?.check();
	});

	async function reload() {
		refused = !(await watcher?.canReload());
		if (!refused) location.reload();
	}
</script>

{#if updateReady}
	<!-- A status, not an alert: nothing is wrong, and nothing is lost by waiting. -->
	<div class="app-update" role="status">
		<span>
			{refused
				? "Something here isn't saved yet. Save or close it first."
				: 'A newer version of the app is available.'}
		</span>
		<Button size="sm" onclick={() => void reload()}>Reload</Button>
	</div>
{/if}

<style>
	/* The message fills the row, so its button sits at the right edge at every width. */
	.app-update {
		pointer-events: auto;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--color-panel);
		color: var(--color-fg);
		box-shadow: 0 18px 38px -24px var(--color-shadow);
		font-size: var(--font-size-sm);
	}

	.app-update :global(button) {
		flex: none;
	}
</style>
