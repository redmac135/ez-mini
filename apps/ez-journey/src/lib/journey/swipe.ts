/** How far an entry slides to show its trash icon, in pixels. */
export const SWIPE_WIDTH = 72;
/** How far a finger moves before it is a swipe or a scroll and no longer a tap. */
const SLOP = 10;

/** What a finger that moved this far is doing. */
export function swipeIntent(dx: number, dy: number): 'tap' | 'swipe' | 'scroll' {
	if (Math.hypot(dx, dy) < SLOP) return 'tap';
	return Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'scroll';
}

/** Where the entry is, for a finger `dx` from where it went down. It only ever slides right. */
export function swipeOffset(dx: number, wasOpen: boolean): number {
	const from = wasOpen ? SWIPE_WIDTH : 0;
	return Math.min(SWIPE_WIDTH, Math.max(0, from + dx));
}

/** Whether it stays open once let go: a third of the way, in either direction, is enough. */
export function staysOpen(offset: number, wasOpen: boolean): boolean {
	return offset > SWIPE_WIDTH * (wasOpen ? 2 / 3 : 1 / 3);
}
