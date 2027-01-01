<script lang="ts" generics="T extends string">
	import type { Snippet } from 'svelte';

	/**
	 * The one Add button at the bottom of a screen, with its choices in a menu above it. A tap
	 * opens the menu; press, slide onto a choice and let go picks it in one move.
	 */
	let {
		options,
		onPick,
		icon,
		label = 'Add',
		outline = false
	}: {
		/** `opensPicker` marks a choice that opens the device's own file or photo menu. */
		options: Array<{ id: T; label: string; opensPicker?: boolean }>;
		onPick: (choice: T) => void;
		/** Draws a choice's icon from its id. */
		icon?: Snippet<[T]>;
		label?: string;
		/** An outline that fills in under the mouse, in both themes, instead of a solid button. */
		outline?: boolean;
	} = $props();

	let open = $state(false);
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

{#if open}
	<button
		type="button"
		class="add-scrim"
		aria-label="Close add menu"
		tabindex="-1"
		onclick={() => (open = false)}
	></button>
	<div class="add-menu" role="menu" aria-label={label}>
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

<div class="add-dock">
	<button
		type="button"
		class="add-button"
		class:outline
		aria-haspopup="menu"
		aria-expanded={open}
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={cancel}
		onclick={keyToggle}
		oncontextmenu={(event) => event.preventDefault()}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true">
			{#if open}
				<path
					d="M6 6l12 12M18 6L6 18"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
				/>
			{:else}
				<path
					d="M12 5v14M5 12h14"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
				/>
			{/if}
		</svg>
		{open ? 'Close' : label}
	</button>
</div>

<style>
	.add-scrim {
		position: fixed;
		inset: 0;
		z-index: 20;
		border: 0;
		background: var(--color-scrim);
		cursor: default;
	}

	.add-dock {
		position: fixed;
		right: 0;
		bottom: calc(var(--space-5) + env(safe-area-inset-bottom));
		left: 0;
		z-index: 22;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}

	.add-button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		height: 3rem;
		padding: 0 var(--space-5);
		border: 0;
		border-radius: var(--radius-round);
		background: var(--color-fg);
		color: var(--color-bg);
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

	.add-menu {
		position: fixed;
		bottom: calc(var(--space-5) + 3.75rem + env(safe-area-inset-bottom));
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

	/* In dark mode the button is always an outline, so solid white doesn't glare. */
	.add-button.outline,
	:global(body[data-theme='dark']) .add-button {
		border: 1.5px solid var(--color-fg);
		background: var(--color-bg);
		color: var(--color-fg);
	}

	/* Only where there is a mouse: after a tap, a phone would keep it filled. */
	@media (hover: hover) {
		.add-button.outline:hover {
			background: var(--color-fg);
			color: var(--color-bg);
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

	.add-button svg {
		width: 18px;
		height: 18px;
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
