<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import Rendered from './Rendered.svelte';
	import type { EditorView } from './basic/remembered-view';

	/**
	 * The page's two views, one at a time. The editor inside stays mounted while the rendered view
	 * shows, so its caret and undo are still there on the way back.
	 */
	let {
		view,
		text,
		resolveImage,
		onOpenLink,
		children
	}: {
		view: EditorView;
		/** What the editor holds. */
		text: string;
		resolveImage?: (src: string) => Promise<string | null> | string | null;
		onOpenLink?: (target: string) => void;
		/** The `Editor`. */
		children: Snippet;
	} = $props();

	let source: HTMLElement;
	let rendered = $state<HTMLElement>();
	let shown: EditorView | undefined;
	/** Where typing goes on after reading, when the caret was in the editor. */
	let caret: Range | null = null;

	/** The lines on the page in the view that shows, with their numbers, from the top. */
	function linesShown(): [number, Element][] {
		if (!rendered) return [...source.querySelectorAll('.line')].map((line, index) => [index, line]);
		return [...rendered.querySelectorAll<HTMLElement>('[data-line]')]
			.filter((element) => !element.querySelector('[data-line]'))
			.map((element) => [Number(element.dataset.line), element]);
	}

	function scroller() {
		for (let box = source.parentElement; box; box = box.parentElement) {
			if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
		}
		return document.documentElement;
	}

	// Before the views change places: remember the line at the top, and put it back there after.
	$effect.pre(() => {
		const next = view;
		if (shown === undefined || shown === next) {
			shown = next;
			return;
		}
		shown = next;
		const box = scroller();
		const top = Math.max(0, box.getBoundingClientRect().top);
		const at = box.scrollTop
			? linesShown().find(([, line]) => line.getBoundingClientRect().bottom > top + 1)
			: undefined;
		const offset = at ? Math.max(top, at[1].getBoundingClientRect().top) : 0;
		if (next === 'rendered') {
			const focused = document.activeElement;
			const typing = focused instanceof HTMLElement && source.contains(focused);
			const selection = getSelection();
			caret = typing && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
			if (typing) focused.blur();
		}
		void tick().then(() => {
			if (next === 'source' && caret) {
				source.querySelector<HTMLElement>('[contenteditable]')?.focus({ preventScroll: true });
				getSelection()?.removeAllRanges();
				getSelection()?.addRange(caret);
			}
			const lines = at ? linesShown() : [];
			const line = lines.find(([number]) => number >= at![0]) ?? lines.at(-1);
			if (line) box.scrollTop += line[1].getBoundingClientRect().top - offset;
		});
	});
</script>

<div class="source" hidden={view === 'rendered'} bind:this={source}>{@render children()}</div>
{#if view === 'rendered'}
	<div class="page" bind:this={rendered}>
		<Rendered {text} {resolveImage} {onOpenLink} />
	</div>
{/if}

<style>
	.source:not([hidden]) {
		display: contents;
	}

	/* The editor's own text size and room around it, so nothing jumps sideways. */
	.page {
		box-sizing: border-box;
		width: 100%;
		padding: var(--editor-page-padding, var(--space-8) var(--space-5));
		font-family: var(--font-family-text, var(--font-family-mono));
		font-variant-numeric: normal;
		font-size: 18px;
	}
</style>
