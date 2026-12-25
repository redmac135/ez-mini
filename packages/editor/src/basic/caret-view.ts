/**
 * Keeps the caret on screen. Browsers scroll to the caret only for edits they make themselves, not
 * when a script sets the selection, and none of them know about a bar an app keeps above the
 * phone's keyboard. So after each edit the editor asks for its caret here.
 */

/** Bars fixed to the bottom of the screen while writing; the caret stays above them. */
export const bottomBars = new Set<HTMLElement>();

/** A keyboard covers at least this much; less is a browser's own toolbar moving. */
export const KEYBOARD_MIN = 80;

interface Span {
	top: number;
	bottom: number;
}

/** Where the moving end of the selection is, in the window's coordinates. */
export function caretSpan(editor: HTMLElement): Span | null {
	const selection = window.getSelection();
	const node = selection?.focusNode;
	if (!selection || !node || !editor.contains(node)) return null;
	const offset = selection.focusOffset;
	const range = document.createRange();
	range.setStart(node, offset);
	const [rect] = range.getClientRects();
	if (rect && rect.height > 0) return rect;
	// Safari can give no box for a caret at the end of a row: the letter before it has one.
	if (node instanceof Text && offset > 0) {
		range.setStart(node, offset - 1);
		range.setEnd(node, offset);
		const before = Array.from(range.getClientRects()).at(-1);
		if (before && before.height > 0) return before;
	}
	// An empty line has no text to measure, only its element.
	const element = node instanceof Element ? node : node.parentElement;
	const line = element?.closest('.line');
	return line ? line.getBoundingClientRect() : null;
}

/** The part of the window that shows: what the keyboard and the bars over it leave free. */
function visibleSpan(): Span {
	const viewport = window.visualViewport;
	const top = viewport?.offsetTop ?? 0;
	const bars = Math.max(0, ...Array.from(bottomBars, (bar) => bar.offsetHeight));
	return { top, bottom: top + (viewport?.height ?? window.innerHeight) - bars };
}

/** How far to scroll so `caret` sits inside `view` with room to spare; 0 when it does already. */
export function scrollNeeded(caret: Span, view: Span) {
	const height = caret.bottom - caret.top;
	const room = Math.max(0, Math.min(height, (view.bottom - view.top - height) / 2));
	if (caret.bottom + room > view.bottom) return caret.bottom + room - view.bottom;
	if (caret.top - room < view.top) return caret.top - room - view.top;
	return 0;
}

const scrolls = (style: CSSStyleDeclaration) => /^(auto|scroll|overlay)$/.test(style.overflowY);

/** The app's own scroller around the editor, or null when the page itself scrolls. */
function scrollerOf(editor: HTMLElement) {
	for (let box = editor.parentElement; box && box !== document.body; box = box.parentElement) {
		if (scrolls(getComputedStyle(box))) return box;
	}
	return null;
}

/** Scrolls the boxes around the editor, then the page, as little as brings the caret into view. */
export function revealCaret(editor: HTMLElement) {
	// Zoomed in, the browser moves the zoomed view over the page, which a script can't.
	if ((window.visualViewport?.scale ?? 1) > 1.01) return;
	const caret = caretSpan(editor);
	if (!caret) return;
	const visible = visibleSpan();
	let { top, bottom } = caret;

	for (let box = editor.parentElement; box && box !== document.body; box = box.parentElement) {
		const style = getComputedStyle(box);
		if (scrolls(style) && box.scrollHeight > box.clientHeight) {
			const frame = box.getBoundingClientRect();
			const shift = scrollNeeded(
				{ top, bottom },
				{
					top: Math.max(frame.top, visible.top) + paddingOf(style.scrollPaddingTop),
					bottom: Math.min(frame.bottom, visible.bottom) - paddingOf(style.scrollPaddingBottom)
				}
			);
			if (shift !== 0) {
				const before = box.scrollTop;
				box.scrollTo({ top: before + shift, behavior: 'instant' });
				top -= box.scrollTop - before;
				bottom -= box.scrollTop - before;
			}
		}
		// The page scrolling behind a fixed box does not move what is in it.
		if (style.position === 'fixed') return;
	}

	const page = getComputedStyle(document.documentElement);
	const shift = scrollNeeded(
		{ top, bottom },
		{
			top: visible.top + paddingOf(page.scrollPaddingTop),
			bottom: visible.bottom - paddingOf(page.scrollPaddingBottom)
		}
	);
	if (shift !== 0) window.scrollBy({ top: shift, behavior: 'instant' });
}

function paddingOf(value: string) {
	return Number.parseFloat(value) || 0;
}

/**
 * How much of the end of the page the on-screen keyboard covers. iOS and Android lay the keyboard
 * over the page without shortening it, so the last lines could never be scrolled above it; the
 * editor adds this much room below its text. An app that shortens its own screen gets 0.
 */
export function keyboardCover(editor: HTMLElement) {
	const viewport = window.visualViewport;
	if (!viewport || viewport.scale > 1.01) return 0;
	const end = scrollerOf(editor)?.getBoundingClientRect().bottom ?? window.innerHeight;
	// Measured from the whole screen, not from where the view is panned to, which would change
	// the page's length while it scrolls.
	const covered =
		end >= window.innerHeight - 1
			? window.innerHeight - viewport.height
			: end - viewport.offsetTop - viewport.height;
	return covered >= KEYBOARD_MIN ? Math.round(covered) : 0;
}
