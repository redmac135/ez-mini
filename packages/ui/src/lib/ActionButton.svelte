<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { followHand } from './hand.ts';

	/**
	 * The one thing to do on a screen, such as Add or Save, floating at its bottom. On a phone it is
	 * a round icon in the corner under the thumb, on the side chosen in `HandSetting`. Anywhere else
	 * it sits in the middle, with its word.
	 *
	 * What counts as a phone is a touch screen narrower than 40rem, here and wherever else it
	 * matters: `AddButton`, `HandSetting` and `--action-height`.
	 */
	let {
		word,
		icon,
		inside = false,
		dock = $bindable(),
		...button
	}: {
		/** Shown beside the icon, and its name to a screen reader where only the icon shows. */
		word: string;
		icon: Snippet;
		/** Floats in the box around it instead of over the whole page. */
		inside?: boolean;
		/** The box that holds the button's place. */
		dock?: HTMLElement;
	} & HTMLButtonAttributes = $props();

	onMount(followHand);
</script>

<div class="action-dock" class:inside bind:this={dock}>
	<button type="button" {...button} class="action-button">
		{@render icon()}<span class="word">{word}</span>
	</button>
</div>

<style>
	.action-dock {
		position: fixed;
		right: 0;
		bottom: var(--action-gap, calc(var(--space-5) + env(safe-area-inset-bottom)));
		left: 0;
		z-index: 22;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}

	.action-dock.inside {
		position: absolute;
		z-index: var(--action-layer, auto);
	}

	/* Filled with the page's own color, so nothing shows through it. */
	.action-button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		height: var(--action-height);
		padding: 0 var(--space-5);
		border: 1.5px solid var(--color-fg);
		border-radius: var(--radius-round);
		background: var(--color-bg);
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-xl);
		font-weight: 500;
		box-shadow: 0 8px 24px var(--color-shadow);
		cursor: pointer;
		pointer-events: auto;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}

	/* Only where there is a mouse: after a tap, a phone would keep it filled. */
	@media (hover: hover) {
		.action-button:hover:not(:disabled) {
			background: var(--color-fg);
			color: var(--color-bg);
		}
	}

	.action-button:disabled {
		opacity: 0.55;
		cursor: default;
	}

	.action-button:focus-visible {
		outline: 2px solid var(--color-fg);
		outline-offset: 2px;
	}

	.action-button :global(svg) {
		flex: none;
		width: 18px;
		height: 18px;
	}

	@media (max-width: 40rem) and (pointer: coarse) {
		.action-dock {
			justify-content: flex-end;
			padding: 0 var(--space-5);
		}

		:global(body[data-hand='left']) .action-dock {
			justify-content: flex-start;
		}

		.action-button {
			width: var(--action-height);
			padding: 0;
		}

		.action-button :global(svg) {
			width: 1.5rem;
			height: 1.5rem;
		}

		.word {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
	}
</style>
