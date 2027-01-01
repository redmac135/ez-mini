<script lang="ts" generics="T extends string">
	import type { Snippet } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade } from 'svelte/transition';
	import ActionButton from './ActionButton.svelte';

	/**
	 * The one Add button at the bottom of a screen, with its choices in a menu above it. A tap
	 * opens the menu; press, slide onto a choice and let go picks it in one move.
	 */
	let {
		options,
		onPick,
		icon,
		label = 'Add'
	}: {
		/** `opensPicker` marks a choice that opens the device's own file or photo menu. */
		options: Array<{ id: T; label: string; opensPicker?: boolean }>;
		onPick: (choice: T) => void;
		/** Draws a choice's icon from its id. */
		icon?: Snippet<[T]>;
		label?: string;
	} = $props();

	let open = $state(false);
	/** `--duration-normal`. What fades out takes no taps, so nothing waits for it. */
	const quick = $derived({ duration: prefersReducedMotion.current ? 0 : 180 });
	/** The option under the finger while pressing and sliding. */
	let hot = $state<T | null>(null);
	let pressing = false;
	let wasOpen = false;
	let moved = false;
	let pointerId: number | null = null;

	function optionAt(x: number, y: number): T | null {
		const element = document.elementFromPoint(x, y);
		const item = element?.closest<HTMLElement>('[data-add]');
		return (item?.dataset.add as T | undefined) ?? null;
	}

	function pick(choice: T) {
		open = false;
		hot = null;
		onPick(choice);
	}

	/**
	 * Whether the browser would refuse `choice` now. Browsers open the device's file menu only for
	 * a tap, and iOS doesn't count a finger that slid or stayed down as one (WebKit's limits are
	 * 45 px and 0.75 s).
	 */
	function needsTap(choice: T) {
		const option = options.find(({ id }) => id === choice);
		return Boolean(option?.opensPicker) && navigator.userActivation?.isActive === false;
	}

	// Tap opens the menu; press, slide onto an option and let go picks it in one move.
	function down(event: PointerEvent) {
		if (event.button !== 0) return;
		pressing = true;
		wasOpen = open;
		moved = false;
		pointerId = event.pointerId;
		(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		open = true;
		hot = null;
	}

	function move(event: PointerEvent) {
		if (!pressing || event.pointerId !== pointerId) return;
		const next = optionAt(event.clientX, event.clientY);
		if (next) moved = true;
		hot = next;
	}

	function up(event: PointerEvent) {
		if (!pressing || event.pointerId !== pointerId) return;
		pressing = false;
		const choice = optionAt(event.clientX, event.clientY);
		if (choice && needsTap(choice)) {
			// Leave the menu open with the choice marked, one tap away, rather than do nothing.
			hot = choice;
			return;
		}
		if (choice) {
			pick(choice);
			return;
		}
		hot = null;
		// A plain tap on an open menu closes it, as does a slide that ends off the options.
		if (moved || wasOpen) open = false;
	}

	function cancel() {
		pressing = false;
		hot = null;
	}

	function keyToggle(event: MouseEvent) {
		// Keyboard activation sends a click with no pointer press before it.
		if (event.detail !== 0) return;
		hot = null;
		open = !open;
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape' && open) open = false;
	}}
/>

<!-- Picking a choice usually takes this button off the screen. It fades then too, over what opens. -->
<div class="add" out:fade|global={quick}>
	{#if open}
		<button
			type="button"
			class="add-scrim"
			transition:fade={quick}
			aria-label="Close add menu"
			tabindex="-1"
			onclick={() => (open = false)}
		></button>
		<div class="add-menu" role="menu" aria-label={label} transition:fade={quick}>
			{#each options as option (option.id)}
				<button
					type="button"
					role="menuitem"
					class="add-option"
					class:hot={hot === option.id}
					data-add={option.id}
					onclick={() => pick(option.id)}
				>
					{@render icon?.(option.id)}{option.label}
				</button>
			{/each}
		</div>
	{/if}

	<ActionButton
		word={open ? 'Close' : label}
		aria-haspopup="menu"
		aria-expanded={open}
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={cancel}
		onclick={keyToggle}
		oncontextmenu={(event) => event.preventDefault()}
	>
		{#snippet icon()}
			<svg viewBox="0 0 24 24" aria-hidden="true">
				<path
					d={open ? 'M6 6l12 12M18 6L6 18' : 'M12 5v14M5 12h14'}
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
				/>
			</svg>
		{/snippet}
	</ActionButton>
</div>

<style>
	/* No size of its own, so it only layers and fades what is in it. */
	.add {
		position: fixed;
		z-index: 22;
	}

	.add-scrim {
		position: fixed;
		inset: 0;
		z-index: 20;
		border: 0;
		background: var(--color-scrim);
		cursor: default;
	}

	.add-menu {
		position: fixed;
		bottom: calc(
			var(--space-5) + var(--action-height) + var(--space-3) + env(safe-area-inset-bottom)
		);
		left: 50%;
		z-index: 22;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		width: 15rem;
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background: var(--add-menu-surface, var(--color-bg));
		box-shadow: 0 12px 30px var(--color-shadow);
		transform: translateX(-50%);
	}

	/* On a phone it lines up with the button, on the thumb's side. */
	@media (max-width: 40rem) and (pointer: coarse) {
		.add-menu {
			right: var(--space-5);
			left: auto;
			width: max-content;
			min-width: 11rem;
			transform: none;
		}

		:global(body[data-hand='left']) .add-menu {
			right: auto;
			left: var(--space-5);
		}
	}

	.add-option {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 2.75rem;
		padding: var(--space-2) var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.add-option :global(svg) {
		width: 18px;
		height: 18px;
		flex: none;
	}

	.add-option:hover,
	.add-option.hot {
		background: var(--color-hover);
	}
</style>
