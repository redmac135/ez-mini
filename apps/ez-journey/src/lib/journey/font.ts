import type { TextFont } from '@ez/editor';

const FONT_KEY = 'ez-journey-font';

export const FONTS: { value: TextFont; label: string }[] = [
	{ value: 'sans', label: 'Sans' },
	{ value: 'serif', label: 'Serif' },
	{ value: 'mono', label: 'Mono' }
];

/** The font for entries, per device. */
export function readFont(): TextFont {
	try {
		const stored = localStorage.getItem(FONT_KEY);
		return FONTS.find(({ value }) => value === stored)?.value ?? 'sans';
	} catch {
		return 'sans';
	}
}

export function writeFont(font: TextFont) {
	try {
		localStorage.setItem(FONT_KEY, font);
	} catch {
		// Kept for this visit only.
	}
}
