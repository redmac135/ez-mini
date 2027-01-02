<script lang="ts">
	import Icon from './Icon.svelte';

	export let title: string;
	/** For a dialog that shows what it is by itself: the title is only read out. */
	export let titleHidden = false;
	export let dismissible = true;
	export let embedded = false;
	export let onClose: () => void = () => {};
	/** Shows a back arrow before the title, for a dialog with views inside it. */
	export let onBack: (() => void) | null = null;
	export let backLabel = 'Back';
	/** Shows a close button at the top right. */
	export let closeButton = false;

	const headingId = `modal-${Math.random().toString(36).slice(2, 10)}`;
</script>

{#if embedded}
	<slot />
	<div class="modal-actions">
		<slot name="actions" />
	</div>
{:else}
	{#if dismissible}
		<button class="modal-scrim" type="button" aria-label="Close dialog" onclick={onClose}></button>
	{:else}
		<div class="modal-scrim" aria-hidden="true"></div>
	{/if}

	<div class="modal" role="dialog" aria-modal="true" aria-labelledby={headingId}>
		{#if onBack || closeButton}
			<div class="modal-header">
				{#if onBack}
					<button class="modal-icon" type="button" aria-label={backLabel} onclick={onBack}
						><Icon name="arrow-left" /></button
					>
				{/if}
				<h2 id={headingId}>{title}</h2>
				{#if closeButton}
					<button class="modal-icon close" type="button" aria-label="Close" onclick={onClose}
						><Icon name="x-mark" /></button
					>
				{/if}
			</div>
		{:else}
			<h2 id={headingId} class:hidden={titleHidden}>{title}</h2>
		{/if}
		<div class="modal-body">
			<slot />
		</div>
		<div class="modal-actions">
			<slot name="actions" />
		</div>
	</div>
{/if}

<style>
	/* What the dialog sits over can give it another middle and less room, as where a keyboard covers
	   part of the page: --modal-middle and --modal-room. */
	.modal-scrim {
		position: fixed;
		inset: 0;
		z-index: 30;
		border: 0;
		background-color: var(--color-scrim);
		transition: var(--theme-transition);
	}

	.modal {
		position: fixed;
		top: var(--modal-middle, 50%);
		left: 50%;
		z-index: 31;
		width: min(24rem, calc(100vw - 2rem));
		max-height: calc(var(--modal-room, 100dvh) - 2rem);
		display: flex;
		flex-direction: column;
		padding: var(--space-4);
		box-sizing: border-box;
		background-color: var(--color-panel);
		color: var(--color-fg);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		box-shadow: 0 18px 50px var(--color-shadow);
		transform: translate(-50%, -50%);
		transition: var(--theme-transition);
	}

	h2,
	.modal-body :global(p) {
		margin: 0;
	}

	h2 {
		font-size: var(--font-size-xl);
		font-weight: var(--font-weight-normal);
	}

	h2.hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	h2.hidden + .modal-body {
		margin-top: 0;
	}

	.modal-body {
		min-height: 0;
		overflow-y: auto;
		/* A body that scrolls also clips sideways; this keeps a little room beside the content, so
		   a focus ring or a shaken button is not cut off and never brings up a scroll bar. */
		margin: var(--space-2) calc(-1 * var(--space-2)) 0;
		padding-inline: var(--space-2);
		font-size: var(--font-size-md);
		color: var(--color-muted);
	}

	.modal-header {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.modal-header h2 {
		flex: 1;
		min-width: 0;
	}

	.modal-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		flex: none;
		padding: 0;
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-muted);
		cursor: pointer;
	}

	.modal-icon:hover,
	.modal-icon:focus-visible {
		background-color: var(--color-hover);
		color: var(--color-fg);
	}

	.modal-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-4);
	}
</style>
