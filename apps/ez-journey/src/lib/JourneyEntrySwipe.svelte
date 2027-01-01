<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Icon } from '@ez/ui';
	import { staysOpen, swipeIntent, swipeOffset, SWIPE_WIDTH } from './journey/swipe';

	/**
	 * Lets a finger slide an entry to the right, to a trash icon behind it. A tap on the entry, a
	 * touch anywhere else or a scroll slides it back. Without a touch screen nothing changes: the
	 * open entry has the same icon.
	 */
	let { children, onDelete }: { children: Snippet; onDelete: () => void } = $props();

	let root: HTMLElement;
	let open = $state(false);
	/** Where the entry is while a finger holds it; null once let go. */
	let held = $state<number | null>(null);
	let offset = $derived(held ?? (open ? SWIPE_WIDTH : 0));
	let start: { id: number; x: number; y: number } | null = null;
	let swiped = false;
	/** The click that may follow this touch belongs to the swipe, not to the entry. */
	let skipClick = false;

	const onTrash = (event: Event) =>
		event.target instanceof Element && event.target.closest('.swipe-delete') !== null;

	function down(event: PointerEvent) {
		swiped = false;
		skipClick = open;
		start =
			event.pointerType === 'touch' && event.isPrimary
				? { id: event.pointerId, x: event.clientX, y: event.clientY }
				: null;
	}

	function move(event: PointerEvent) {
		if (!start || event.pointerId !== start.id) return;
		const dx = event.clientX - start.x;
		if (!swiped) {
			const intent = swipeIntent(dx, event.clientY - start.y);
			if (intent === 'scroll') start = null;
			if (intent !== 'swipe') return;
			swiped = true;
			skipClick = true;
			root.setPointerCapture(event.pointerId);
		}
		held = swipeOffset(dx, open);
	}

	function up(event: PointerEvent) {
		if (held !== null) open = staysOpen(held, open);
		// A tap on an open entry slides it back.
		else if (start && !onTrash(event)) open = false;
		cancel();
	}

	/** The browser took the finger over, to scroll or to go back. */
	function cancel() {
		start = null;
		held = null;
	}

	function click(event: MouseEvent) {
		// A key or a screen reader clicks with no touch before it.
		const ownClick = skipClick && event.detail > 0;
		if (onTrash(event) || (!open && !ownClick)) return;
		event.preventDefault();
		event.stopPropagation();
		if (!swiped || !ownClick) open = false;
		skipClick = false;
	}

	function remove() {
		open = false;
		onDelete();
	}

	$effect(() => {
		if (!open) return;
		const close = (event: Event) => {
			if (event.type === 'scroll' || !root.contains(event.target as Node)) open = false;
		};
		window.addEventListener('scroll', close, { passive: true });
		document.addEventListener('pointerdown', close, true);
		return () => {
			window.removeEventListener('scroll', close);
			document.removeEventListener('pointerdown', close, true);
		};
	});
</script>

<div
	bind:this={root}
	class="swipe"
	class:open={offset > 0}
	class:held={held !== null}
	style:--swipe-width={`${SWIPE_WIDTH}px`}
	role="presentation"
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={cancel}
	onclickcapture={click}
>
	<button
		type="button"
		class="swipe-delete"
		aria-label="Delete journal entry"
		style:opacity={offset / SWIPE_WIDTH}
		onclick={remove}
		ontouchend={(event) => {
			// Chrome gives no click for a tap that comes right after a quick swipe.
			if (swiped) return;
			event.preventDefault();
			remove();
		}}
	>
		<Icon name="delete" />
	</button>
	<div class="swipe-entry" style:transform={offset > 0 ? `translateX(${offset}px)` : null}>
		{@render children()}
	</div>
</div>

<style>
	/* The entry slides off the edge of the screen on a phone; the rest is room for a focus ring. */
	.swipe {
		position: relative;
		margin: 0 calc(-1 * var(--space-5)) 0 calc(-1 * var(--space-1));
		padding: 0 var(--space-5) 0 var(--space-1);
		overflow-x: clip;
		/* Up and down stays the browser's, so scrolling feels as it does anywhere else. */
		touch-action: pan-y pinch-zoom;
	}

	.swipe-entry {
		position: relative;
		transition: transform var(--duration-normal) var(--ease-standard);
	}

	.swipe-delete {
		position: absolute;
		top: 0;
		bottom: 0;
		left: var(--space-1);
		display: flex;
		align-items: center;
		justify-content: center;
		width: var(--swipe-width);
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-fg);
		cursor: pointer;
		visibility: hidden;
		transition:
			opacity var(--duration-normal) var(--ease-standard),
			visibility var(--duration-normal);
	}

	.open .swipe-delete {
		visibility: visible;
	}

	.held .swipe-entry,
	.held .swipe-delete {
		transition: none;
	}

	.swipe-delete :global(svg) {
		width: 1.25rem;
		height: 1.25rem;
	}

	@media (prefers-reduced-motion: reduce) {
		.swipe-entry,
		.swipe-delete {
			transition: none;
		}
	}
</style>
