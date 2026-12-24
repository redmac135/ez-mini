<script lang="ts">
	import { tick } from 'svelte';

	interface ToastNotice {
		id: number;
		message: string;
	}

	export let notices: ToastNotice[] = [];
	export let onDismiss: (id: number) => void = () => {};
	/**
	 * An open menu, in viewport pixels, that notices move clear of: to its left when they fit
	 * there, otherwise below it. They glide back to their own place once it closes. Give `right`
	 * for one that may end before the notices begin, such as a window in the middle.
	 */
	export let avoid: { left: number; right?: number; bottom: number } | null = null;
	/**
	 * For an app whose top bar hides: true while it is hidden. Notices then sit in the corner the
	 * bar left, and glide down below it when it shows again.
	 */
	export let raised = false;

	const GAP = 12;
	let stack: HTMLDivElement | null = null;
	let shift = '';

	$: void placeClear(avoid, notices.length);

	async function placeClear(menu: typeof avoid, count: number) {
		await tick();
		if (!menu || !stack || count === 0) {
			shift = '';
			return;
		}
		// offsetLeft and offsetTop ignore the transform, so these are the stack's own place.
		const left = stack.offsetLeft;
		const right = left + stack.offsetWidth;
		const top = stack.offsetTop;
		if (
			right <= menu.left - GAP ||
			top >= menu.bottom + GAP ||
			(menu.right !== undefined && left >= menu.right + GAP)
		) {
			shift = '';
		} else if (menu.left - GAP - stack.offsetWidth >= GAP) {
			shift = `translateX(${menu.left - GAP - right}px)`;
		} else {
			shift = `translateY(${menu.bottom + GAP - top}px)`;
		}
	}
</script>

{#if notices.length > 0}
	<div
		bind:this={stack}
		class="toast-stack"
		class:raised
		style:transform={shift || null}
		aria-live="polite"
		aria-atomic="false"
	>
		{#each notices as notice (notice.id)}
			<button type="button" class="toast" onclick={() => onDismiss(notice.id)}>
				<span class="toast-message">{notice.message}</span>
			</button>
		{/each}
	</div>
{/if}

<style>
	.toast-stack {
		/* Below the top bar, and in its place: the bar's own distance from the top edge. */
		--below-bar: max(
			calc(var(--space-8) + var(--space-1)),
			calc(env(safe-area-inset-top) + var(--space-7))
		);
		--in-corner: max(var(--space-3), env(safe-area-inset-top));

		position: fixed;
		top: var(--below-bar);
		right: max(var(--space-4), env(safe-area-inset-right));
		/* Above full-screen dialogs such as Search (1000), so a notice raised under one is seen. */
		z-index: 1100;
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: var(--space-3);
		pointer-events: none;
		transition: transform var(--duration-slow) var(--ease-standard);
	}

	.toast-stack.raised {
		transform: translateY(calc(var(--in-corner) - var(--below-bar)));
	}

	@media (prefers-reduced-motion: reduce) {
		.toast-stack {
			transition: none;
		}
	}

	.toast {
		pointer-events: auto;
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		max-width: min(22rem, calc(100vw - 2rem));
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		background-color: var(--color-panel);
		color: var(--color-fg);
		box-shadow: 0 18px 38px -24px var(--color-shadow);
		backdrop-filter: blur(12px);
		cursor: pointer;
		text-align: left;
		white-space: normal;
		font: inherit;
		font-family: inherit;
		appearance: none;
		-webkit-appearance: none;
		transition: var(--theme-transition);
	}

	.toast-message {
		min-width: 0;
		flex: 1;
		font-size: var(--font-size-md);
		line-height: var(--line-height-tight);
	}
</style>
