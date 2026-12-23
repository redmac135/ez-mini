<script lang="ts">
	import { onMount, tick } from 'svelte';

	export let label = 'Menu';
	export let verticalOffset = '0.25rem';
	export let onDismiss: () => void = () => {};
	export let dismissOnEscape = true;
	/** `menu` for a list of actions; `dialog` when it holds a field, such as a day picker. */
	export let role: 'menu' | 'dialog' = 'menu';
	/** Which edge of its anchor it lines up with; it flips when that would leave the window. */
	export let align: 'start' | 'end' = 'end';

	/** Room kept between a menu that floats above a window and the edges of the screen. */
	const SCREEN_MARGIN = 8;

	let menu: HTMLDivElement | null = null;
	let alignLeft = align === 'start';
	/**
	 * A menu opened inside a window (a modal dialog) floats in the browser's top layer, so the
	 * window's scrolling body can't clip it or grow a scroll bar around it. Anywhere else it stays
	 * under its anchor, below any window that opens later.
	 */
	let floating = false;

	async function updateAlignment() {
		await tick();
		if (!menu || typeof window === 'undefined') {
			return;
		}

		const parentRect = menu.parentElement?.getBoundingClientRect();
		if (!parentRect) {
			return;
		}

		const menuWidth = menu.offsetWidth;
		const rightAlignedLeft = parentRect.right - menuWidth;
		const leftAlignedRight = parentRect.left + menuWidth;
		const fitsLeftAligned = leftAlignedRight <= window.innerWidth - 8;
		alignLeft =
			align === 'start'
				? fitsLeftAligned || rightAlignedLeft < 8
				: rightAlignedLeft < 8 && fitsLeftAligned;
	}

	function opensInsideWindow(element: HTMLDivElement) {
		const anchor = element.parentElement;
		return (
			typeof element.showPopover === 'function' &&
			anchor !== null &&
			anchor.closest('[aria-modal="true"]') !== null
		);
	}

	/** Puts a floating menu next to its anchor, keeping all of it on screen. */
	function placeFloating() {
		const anchor = menu?.parentElement;
		if (!menu || !anchor || !floating) {
			return;
		}

		const viewport = window.visualViewport;
		const viewLeft = viewport?.offsetLeft ?? 0;
		const viewTop = viewport?.offsetTop ?? 0;
		const viewWidth = viewport?.width ?? window.innerWidth;
		const viewHeight = viewport?.height ?? window.innerHeight;
		const screenLeft = viewLeft + SCREEN_MARGIN;
		const screenTop = viewTop + SCREEN_MARGIN;
		const screenRight = viewLeft + viewWidth - SCREEN_MARGIN;
		const screenBottom = viewTop + viewHeight - SCREEN_MARGIN;

		// Measure at the top left corner, at full height, so the screen edge doesn't squeeze it.
		menu.style.maxHeight = '';
		menu.style.left = '0px';
		menu.style.top = `calc(0px + ${verticalOffset})`;
		const gap = parseFloat(getComputedStyle(menu).top) || 0;
		const width = menu.offsetWidth;
		const height = menu.offsetHeight;
		const box = anchor.getBoundingClientRect();

		// Line up with the chosen edge of the anchor, or the other one when that leaves the screen.
		const fitsStart = box.left + width <= screenRight;
		const fitsEnd = box.right - width >= screenLeft;
		const startAligned = align === 'start' ? fitsStart || !fitsEnd : fitsStart && !fitsEnd;
		let left = startAligned ? box.left : box.right - width;
		left = Math.min(Math.max(left, screenLeft), Math.max(screenLeft, screenRight - width));

		// Below the anchor, or above it when only that side has room; a menu taller than either
		// side scrolls inside itself.
		const roomBelow = screenBottom - (box.bottom + gap);
		const roomAbove = box.top - gap - screenTop;
		const below = height <= roomBelow || roomBelow >= roomAbove;
		const room = Math.max(0, below ? roomBelow : roomAbove);
		const top = below ? box.bottom + gap : box.top - gap - Math.min(height, room);

		if (height > room) {
			menu.style.maxHeight = `${room}px`;
		}
		menu.style.left = `${left}px`;
		menu.style.top = `${top}px`;
		alignLeft = startAligned;
	}

	onMount(() => {
		let frame = 0;
		let resizeObserver: ResizeObserver | null = null;

		function reposition() {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				if (floating) {
					placeFloating();
				} else {
					void updateAlignment();
				}
			});
		}

		if (menu && opensInsideWindow(menu)) {
			floating = true;
			void tick().then(() => {
				if (!menu?.isConnected) return;
				menu.showPopover();
				placeFloating();
				// The anchor moves when the window scrolls or the screen changes size, and the menu
				// changes size with its content, such as a picker switching views.
				window.addEventListener('scroll', reposition, { capture: true, passive: true });
				window.visualViewport?.addEventListener('resize', reposition);
				window.visualViewport?.addEventListener('scroll', reposition);
				if (typeof ResizeObserver === 'function') {
					resizeObserver = new ResizeObserver(reposition);
					resizeObserver.observe(menu);
					if (menu.parentElement) resizeObserver.observe(menu.parentElement);
				}
			});
		} else {
			void updateAlignment();
		}
		window.addEventListener('resize', reposition);

		function handlePointerDown(event: PointerEvent) {
			const target = event.target;
			const anchor = menu?.parentElement;
			if (target instanceof Node && anchor?.contains(target)) return;
			onDismiss();
		}

		function handleKeyDown(event: KeyboardEvent) {
			if (dismissOnEscape && event.key === 'Escape') onDismiss();
		}

		document.addEventListener('pointerdown', handlePointerDown);
		document.addEventListener('keydown', handleKeyDown);

		return () => {
			cancelAnimationFrame(frame);
			resizeObserver?.disconnect();
			window.removeEventListener('resize', reposition);
			window.removeEventListener('scroll', reposition, { capture: true });
			window.visualViewport?.removeEventListener('resize', reposition);
			window.visualViewport?.removeEventListener('scroll', reposition);
			document.removeEventListener('pointerdown', handlePointerDown);
			document.removeEventListener('keydown', handleKeyDown);
		};
	});
</script>

<div
	bind:this={menu}
	class:align-left={alignLeft}
	class:floating
	class="floating-menu"
	{role}
	aria-label={label}
	popover={floating ? 'manual' : undefined}
	style={floating ? undefined : `top: calc(100% + ${verticalOffset})`}
>
	<slot />
</div>

<style>
	.floating-menu {
		position: absolute;
		right: 0;
		z-index: 2;
		min-width: 8.5rem;
		max-width: calc(100vw - 1rem);
		padding: var(--space-1);
		background-color: var(--color-panel);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2);
		box-shadow: 0 12px 30px var(--color-shadow);
		display: flex;
		flex-direction: column;
		font-size: var(--font-size-sm);
		color: var(--color-fg);
		transition: var(--theme-transition);
	}

	.floating-menu.align-left {
		right: auto;
		left: 0;
	}

	/* In the top layer, placed against the screen by placeFloating, so the window can't clip it. */
	.floating-menu.floating {
		position: fixed;
		inset: auto;
		margin: 0;
		box-sizing: border-box;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.floating-menu :global(button) {
		padding: var(--space-2) var(--space-3);
		text-align: left;
		border: 0;
		border-radius: var(--radius-1);
		background-color: transparent;
		font: inherit;
		color: inherit;
		cursor: pointer;
		transition: var(--theme-transition);
	}

	.floating-menu :global(.menu-stat) {
		padding: var(--space-2) var(--space-3);
		color: var(--color-muted);
	}

	.floating-menu :global(button:hover) {
		background-color: var(--color-hover);
	}

	.floating-menu :global(button:focus-visible) {
		background-color: var(--color-hover);
		outline: 2px solid var(--color-border);
		outline-offset: -2px;
	}
</style>
