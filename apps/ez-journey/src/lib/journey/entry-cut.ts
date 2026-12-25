/** About 14 lines of a minimized entry show, in CSS pixels. */
const SHOWN = 384;
/** The end of what shows fades out; `JourneyEntryCard` draws it this tall. */
const FADE = 96;
/** An entry only this much longer shows whole: a fade that hides a line or two is worse. */
const SPARE = 80;

/**
 * How much of an entry of this height its card shows, or null for all of it. A photo is never cut
 * through, nor faded: the cut moves below it, far enough for the fade to fall on what follows.
 */
export function cutHeight(
	height: number,
	photos: { top: number; bottom: number }[] = []
): number | null {
	let shown = SHOWN;
	for (const { top, bottom } of photos) {
		if (top < shown && bottom > shown - FADE) shown = bottom + FADE + 16;
	}
	return height > shown + SPARE ? shown : null;
}
