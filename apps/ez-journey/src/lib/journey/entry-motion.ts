import type { ElementBounds } from '../journey';

/**
 * How an entry grows out of its card and folds back into it.
 *
 * Only `transform` and `opacity` ever change, so the browser plays the whole motion without laying
 * out or repainting the page: a plain sheet stretches from the card to the full screen, each photo
 * travels on its own above it, and the writing fades in once the sheet is there to hold it.
 */

export const ENTRY_MOTION_MS = 360;
const EASE = [0.2, 0, 0, 1] as const;
const EASE_CSS = `cubic-bezier(${EASE.join(', ')})`;
/** Steps a photo's path is worked out in; the browser fills in between them. */
const STEPS = 24;
/** How long a tap may wait for its photos to be ready to draw before the motion starts anyway. */
const PHOTO_WAIT_MS = 120;

/** A photo at rest: the box it shows through, and the whole picture behind that box. */
export type PhotoPose = { frame: ElementBounds; picture: ElementBounds };

/** The curve every part of the motion follows: progress along the path at a moment in time. */
export function easeEntry(time: number): number {
	if (time <= 0) return 0;
	if (time >= 1) return 1;
	const [x1, y1, x2, y2] = EASE;
	const bezier = (a: number, b: number, t: number) =>
		3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3;
	let low = 0;
	let high = 1;
	for (let i = 0; i < 24; i += 1) {
		const middle = (low + high) / 2;
		if (bezier(x1, x2, middle) < time) low = middle;
		else high = middle;
	}
	return bezier(y1, y2, (low + high) / 2);
}

export function mixBounds(from: ElementBounds, to: ElementBounds, progress: number): ElementBounds {
	const mix = (a: number, b: number) => a + (b - a) * progress;
	return {
		top: mix(from.top, to.top),
		left: mix(from.left, to.left),
		width: mix(from.width, to.width),
		height: mix(from.height, to.height)
	};
}

/** Where the whole picture lies when it fills `frame` and the rest is cropped evenly. */
export function coverBounds(
	frame: ElementBounds,
	picture: { width: number; height: number }
): ElementBounds {
	const scale = Math.max(frame.width / picture.width, frame.height / picture.height);
	const width = picture.width * scale;
	const height = picture.height * scale;
	return {
		top: frame.top + (frame.height - height) / 2,
		left: frame.left + (frame.width - width) / 2,
		width,
		height
	};
}

/** The transform that shows something laid out at `rest` in `target` (from its top left corner). */
export function transformOnto(rest: ElementBounds, target: ElementBounds): string {
	const round = (value: number) => Number(value.toFixed(5));
	return (
		`translate(${round(target.left - rest.left)}px, ${round(target.top - rest.top)}px) ` +
		`scale(${round(target.width / rest.width)}, ${round(target.height / rest.height)})`
	);
}

/**
 * A photo's path, for a box laid out at `rest.frame` with the picture inside it at `rest.picture`.
 * Stretching the box would stretch the picture with it, so at every step the picture is given the
 * opposite: it keeps its own proportions while the crop around it opens or closes.
 */
export function photoPath(
	rest: PhotoPose,
	from: PhotoPose,
	to: PhotoPose
): { frame: string[]; picture: string[] } {
	const frame: string[] = [];
	const picture: string[] = [];
	const inside = (box: ElementBounds, outer: ElementBounds, scaleX: number, scaleY: number) => ({
		left: (box.left - outer.left) / scaleX,
		top: (box.top - outer.top) / scaleY,
		width: box.width / scaleX,
		height: box.height / scaleY
	});
	const pictureRest = inside(rest.picture, rest.frame, 1, 1);
	for (let step = 0; step <= STEPS; step += 1) {
		const progress = easeEntry(step / STEPS);
		const box = mixBounds(from.frame, to.frame, progress);
		const whole = mixBounds(from.picture, to.picture, progress);
		frame.push(transformOnto(rest.frame, box));
		picture.push(
			transformOnto(
				pictureRest,
				inside(whole, box, box.width / rest.frame.width, box.height / rest.frame.height)
			)
		);
	}
	return { frame, picture };
}

export type EntryMotion = {
	/** Settles when the motion has played, in whichever direction it ended up going. */
	finished: Promise<void>;
	/** Turns round from wherever it is now, keeping its speed. */
	reverse(): Promise<void>;
	/** Jumps to the end. */
	finish(): void;
	/** Removes everything the motion added and shows the real photos again. */
	clear(): void;
};

export type EntryMotionParts = {
	/** The plain background that grows. */
	sheet: HTMLElement;
	/** An empty layer above the writing; travelling photos are put here. */
	photoLayer: HTMLElement;
	/** What fades in and out: the top bar, the writing, the bar above the keyboard. */
	contents: HTMLElement[];
	/** Where the entry's own photos are. */
	editor: HTMLElement;
};

export function prefersReducedMotion() {
	return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const boundsOf = (element: Element): ElementBounds => {
	const { top, left, width, height } = element.getBoundingClientRect();
	return { top, left, width, height };
};

type PhotoPair = { inCard: HTMLImageElement; inEditor: HTMLImageElement };

/** The photos the card and the open entry both show, matched by id and then by order. */
function pairPhotos(card: HTMLElement | null, editor: HTMLElement): PhotoPair[] {
	if (!card) return [];
	// Both views of the entry hold its photos; the one that shows is the one with a size.
	const waiting = [
		...editor.querySelectorAll<HTMLImageElement>('.image-frame img[data-src]')
	].filter((image) => image.getClientRects().length > 0);
	const pairs: PhotoPair[] = [];
	for (const inCard of card.querySelectorAll<HTMLImageElement>('[data-photo-id] img')) {
		const id = inCard.closest<HTMLElement>('[data-photo-id]')?.dataset.photoId;
		const index = waiting.findIndex((image) => image.dataset.src === `photo:${id}`);
		if (index < 0) continue;
		pairs.push({ inCard, inEditor: waiting.splice(index, 1)[0]! });
	}
	return pairs;
}

function loaded(image: HTMLImageElement) {
	if (image.complete && image.naturalWidth > 0) return Promise.resolve();
	return new Promise<void>((resolve) => {
		image.addEventListener('load', () => resolve(), { once: true });
		image.addEventListener('error', () => resolve(), { once: true });
	});
}

/**
 * Waits, briefly, until the entry's photos have their size and can be drawn at once. Without it the
 * writing would be measured before the photo pushed it down, and the photo would appear late.
 */
export async function photosReady(card: HTMLElement | null, editor: HTMLElement) {
	const pairs = pairPhotos(card, editor);
	if (pairs.length === 0) return;
	await Promise.race([
		Promise.all(
			pairs.map(async ({ inEditor }) => {
				await loaded(inEditor);
				await inEditor.decode().catch(() => {});
			})
		),
		new Promise((resolve) => setTimeout(resolve, PHOTO_WAIT_MS))
	]);
}

/** Two frames, so what was just shown is on screen; a hidden tab draws none, so not for long. */
export function painted() {
	return Promise.race([
		new Promise<void>((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
		),
		new Promise<void>((resolve) => setTimeout(resolve, 100))
	]);
}

/**
 * Plays the entry opening out of `source`, or closing into it. `card` is the timeline card there,
 * when there is one, so its photos can travel; everything is measured once, before anything moves.
 */
export function playEntryMotion(
	direction: 'open' | 'close',
	parts: EntryMotionParts,
	source: ElementBounds,
	card: HTMLElement | null
): EntryMotion {
	const opening = direction === 'open';
	const screen = boundsOf(parts.sheet);
	const onScreen = (box: ElementBounds) =>
		box.width > 0 &&
		box.height > 0 &&
		box.top < screen.top + screen.height &&
		box.top + box.height > screen.top;

	// Every measurement comes before the first change, so the browser lays the page out once.
	const travelling = pairPhotos(card, parts.editor).flatMap(({ inCard, inEditor }) => {
		const natural = { width: inEditor.naturalWidth, height: inEditor.naturalHeight };
		if (!natural.width || !natural.height || !inCard.naturalWidth) return [];
		const cardFrame = boundsOf(inCard);
		const openFrame = boundsOf(inEditor);
		// A photo scrolled out of view at either end fades with the writing instead.
		if (!onScreen(cardFrame) || !onScreen(openFrame)) return [];
		const cardPose = { frame: cardFrame, picture: coverBounds(cardFrame, natural) };
		const openPose = { frame: openFrame, picture: coverBounds(openFrame, natural) };
		return [
			{
				inCard,
				inEditor,
				rest: openPose,
				path: opening
					? photoPath(openPose, cardPose, openPose)
					: photoPath(openPose, openPose, cardPose),
				radius: getComputedStyle(inEditor).borderRadius
			}
		];
	});

	const animations: Animation[] = [];
	const play = (element: HTMLElement, frames: Keyframe[], delay: number, duration: number) => {
		animations.push(
			element.animate(frames, {
				delay,
				duration,
				// Every part lasts as long as the whole, so turning round keeps them together.
				endDelay: ENTRY_MOTION_MS - delay - duration,
				fill: 'both'
			})
		);
	};

	const folded = transformOnto(screen, {
		...source,
		width: Math.max(1, source.width),
		height: Math.max(1, source.height)
	});
	parts.sheet.style.transformOrigin = '0 0';
	play(
		parts.sheet,
		(opening ? [folded, 'none'] : ['none', folded]).map((transform) => ({
			transform,
			easing: EASE_CSS
		})),
		0,
		ENTRY_MOTION_MS
	);
	// The fades overlap, so there is never a moment with neither the card nor the writing to see.
	if (opening) {
		play(parts.sheet, [{ opacity: 0 }, { opacity: 1 }], 0, 90);
		for (const part of parts.contents) play(part, [{ opacity: 0 }, { opacity: 1 }], 45, 180);
	} else {
		for (const part of parts.contents) play(part, [{ opacity: 1 }, { opacity: 0 }], 0, 140);
		play(parts.sheet, [{ opacity: 1 }, { opacity: 0 }], 110, 190);
	}

	for (const { inEditor, rest, path, radius } of travelling) {
		const frame = document.createElement('span');
		const picture = inEditor.cloneNode() as HTMLImageElement;
		for (const name of picture.getAttributeNames()) {
			if (name !== 'src') picture.removeAttribute(name);
		}
		picture.alt = '';
		picture.decoding = 'sync';
		const layer = {
			position: 'absolute',
			transformOrigin: '0 0',
			willChange: 'transform'
		};
		Object.assign(frame.style, layer, {
			top: `${rest.frame.top - screen.top}px`,
			left: `${rest.frame.left - screen.left}px`,
			width: `${rest.frame.width}px`,
			height: `${rest.frame.height}px`,
			overflow: 'hidden',
			borderRadius: radius
		});
		Object.assign(picture.style, layer, {
			top: `${rest.picture.top - rest.frame.top}px`,
			left: `${rest.picture.left - rest.frame.left}px`,
			width: `${rest.picture.width}px`,
			height: `${rest.picture.height}px`,
			maxWidth: 'none'
		});
		frame.append(picture);
		parts.photoLayer.append(frame);
		const linear = (transforms: string[]) => transforms.map((transform) => ({ transform }));
		play(frame, linear(path.frame), 0, ENTRY_MOTION_MS);
		play(picture, linear(path.picture), 0, ENTRY_MOTION_MS);
	}

	const hideRealPhotos = () => {
		for (const { inCard, inEditor } of travelling) {
			inCard.style.visibility = 'hidden';
			inEditor.style.visibility = 'hidden';
		}
	};
	const showRealPhotos = () => {
		for (const { inCard, inEditor } of travelling) {
			inCard.style.removeProperty('visibility');
			inEditor.style.removeProperty('visibility');
		}
	};
	const settle = async () => {
		await Promise.all(animations.map((animation) => animation.finished));
		if (travelling.length === 0) return;
		// The travelling copy stays on top until the photo it stands for has been drawn beneath it.
		showRealPhotos();
		await painted();
	};

	hideRealPhotos();
	return {
		finished: settle(),
		reverse() {
			hideRealPhotos();
			for (const animation of animations) animation.reverse();
			return settle();
		},
		finish() {
			for (const animation of animations) animation.finish();
		},
		clear() {
			for (const animation of animations) animation.cancel();
			parts.photoLayer.replaceChildren();
			showRealPhotos();
		}
	};
}
