/** About 14 lines of a minimized entry show, in CSS pixels. */
const SHOWN = 384;
/** The end of what shows fades out; `JourneyEntryCard` draws it this tall. */
const FADE = 96;
/** An entry only this much longer shows whole: a fade that hides a line or two is worse. */
const SPARE = 80;

type Box = { top: number; bottom: number };

/**
 * How much of an entry of this height its card shows, or null for all of it. A photo is never cut
 * through, nor faded: the cut moves below it, far enough for the fade to fall on what follows.
 * `rows` are the lines with something on them. Empty lines take up room like any other, but a fade
 * over nothing else would look like the entry's end, so then the cut moves up to the last words.
 */
export function cutHeight(height: number, photos: Box[] = [], rows: Box[] = []): number | null {
	let shown = SHOWN;
	for (const { top, bottom } of photos) {
		if (top < shown && bottom > shown - FADE) shown = bottom + FADE + 16;
	}
	if (height <= shown + SPARE) return null;
	const readable = shown - FADE / 2;
	const end = Math.max(0, ...rows.filter(({ top }) => top < readable).map(({ bottom }) => bottom));
	const clear = photos.every(({ top, bottom }) => top >= shown || bottom <= end - FADE);
	return end > 0 && end < readable && clear ? end : shown;
}
