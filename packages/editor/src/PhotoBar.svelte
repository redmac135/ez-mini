<script lang="ts" module>
	/**
	 * Phones and tablets: no hover and a coarse pointer. These get the bar above the keyboard;
	 * everything else gets its host's photo button in the top bar, so the two never show at once.
	 */
	export const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { bottomBars } from './basic/caret-view';

	let {
		visible = false,
		onPhotos,
		label = 'Photo'
	}: {
		/** True while the editor has the caret, so the keyboard is up. */
		visible?: boolean;
		/** The picked image files; the host stores them and calls the editor's `insertLines`. */
		onPhotos: (files: File[]) => void;
		label?: string;
	} = $props();

	let touch = $state(false);
	let keyboardInset = $state(0);
	let input = $state<HTMLInputElement>();
	let bar = $state<HTMLElement>();
	/** The picker briefly takes focus from the editor; keep the bar while it is open. */
	let picking = $state(false);

	// The editor keeps its caret above the bar.
	$effect(() => {
		const shown = bar;
		if (!shown) return;
		bottomBars.add(shown);
		return () => bottomBars.delete(shown);
	});

	onMount(() => {
		const media = window.matchMedia(TOUCH_QUERY);
		const updateTouch = () => (touch = media.matches);
		updateTouch();
		media.addEventListener('change', updateTouch);
		const viewport = window.visualViewport;
		// iOS keeps fixed elements at the bottom of the layout viewport, which the keyboard
		// covers; the visual viewport is the part still showing, so the bar sits on its edge.
		const updateInset = () => {
			if (!viewport) return;
			keyboardInset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
		};
		updateInset();
		viewport?.addEventListener('resize', updateInset);
		viewport?.addEventListener('scroll', updateInset);
		return () => {
			media.removeEventListener('change', updateTouch);
			viewport?.removeEventListener('resize', updateInset);
			viewport?.removeEventListener('scroll', updateInset);
		};
	});
</script>

{#if touch && (visible || picking)}
	<div
		bind:this={bar}
		class="photo-bar"
		role="toolbar"
		aria-label="Writing tools"
		style={`bottom: ${keyboardInset}px`}
	>
		<button
			type="button"
			onpointerdown={(event) => event.preventDefault()}
			onclick={() => {
				picking = true;
				input?.click();
			}}
		>
			<svg viewBox="0 0 24 24" aria-hidden="true"
				><rect
					x="4"
					y="5"
					width="16"
					height="14"
					rx="2"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
				/><circle
					cx="9"
					cy="10"
					r="1.5"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
				/><path
					d="M20 15l-5-5-9 9"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					stroke-linecap="round"
					stroke-linejoin="round"
				/></svg
			>{label}
		</button>
	</div>
{/if}
<!-- No `capture`, so the phone offers its own menu: photo library, camera or files. -->
<input
	bind:this={input}
	type="file"
	accept="image/*"
	multiple
	hidden
	oncancel={() => (picking = false)}
	onchange={(event) => {
		const target = event.currentTarget;
		const files = Array.from(target.files ?? []);
		target.value = '';
		picking = false;
		if (files.length) onPhotos(files);
	}}
/>

<style>
	.photo-bar {
		position: fixed;
		right: 0;
		left: 0;
		z-index: 40;
		display: flex;
		align-items: center;
		gap: var(--space-1);
		box-sizing: border-box;
		padding: var(--space-1) var(--space-3);
		padding-left: max(var(--space-3), env(safe-area-inset-left));
		border-top: 1px solid var(--color-border);
		background: var(--color-bg);
	}

	button {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 2.5rem;
		padding: 0 var(--space-3);
		border: 0;
		border-radius: var(--radius-1);
		background: transparent;
		color: var(--color-fg);
		font: inherit;
		font-size: var(--font-size-sm);
		cursor: pointer;
	}

	button:hover {
		background: var(--color-hover);
	}

	svg {
		width: 1.25rem;
		height: 1.25rem;
	}
</style>
