import type { TextFont } from '@ez/editor';

export type ThemeMode = 'light' | 'dark';
export type CountVisibility = 'pinned' | 'auto' | 'hidden';

export interface EditorPreferences {
	themeMode: ThemeMode;
	spellcheckEnabled: boolean;
	countVisibility: CountVisibility;
	/** The font for writing, as chosen. `shownFont` is the one on screen. */
	font: TextFont;
	/** Vim keys in the editor (issue #53). */
	vimMode: boolean;
}

export const DEFAULT_PREFERENCES: EditorPreferences = {
	themeMode: 'light',
	spellcheckEnabled: true,
	countVisibility: 'auto',
	font: 'sans',
	vimMode: false
};

const FONT_ORDER: TextFont[] = ['sans', 'serif', 'mono'];

const COUNT_VISIBILITY_ORDER: CountVisibility[] = ['pinned', 'auto', 'hidden'];

export function normalizePreferences(value: unknown): EditorPreferences {
	if (!value || typeof value !== 'object') {
		return DEFAULT_PREFERENCES;
	}

	const candidate = value as Partial<EditorPreferences>;

	return {
		themeMode: candidate.themeMode === 'dark' ? 'dark' : 'light',
		spellcheckEnabled:
			typeof candidate.spellcheckEnabled === 'boolean'
				? candidate.spellcheckEnabled
				: DEFAULT_PREFERENCES.spellcheckEnabled,
		countVisibility: COUNT_VISIBILITY_ORDER.includes(candidate.countVisibility as CountVisibility)
			? (candidate.countVisibility as CountVisibility)
			: DEFAULT_PREFERENCES.countVisibility,
		font: FONT_ORDER.includes(candidate.font as TextFont)
			? (candidate.font as TextFont)
			: DEFAULT_PREFERENCES.font,
		vimMode: candidate.vimMode === true
	};
}

/** Vim moves by column, so it is always monospace; the chosen font returns when it goes off. */
export function shownFont({ font, vimMode }: EditorPreferences): TextFont {
	return vimMode ? 'mono' : font;
}

export function cycleFont(value: TextFont): TextFont {
	return FONT_ORDER[(FONT_ORDER.indexOf(value) + 1) % FONT_ORDER.length]!;
}

export function getFontLabel(value: TextFont): string {
	return { sans: 'Sans font', serif: 'Serif font', mono: 'Mono font' }[value];
}

export function cycleCountVisibility(value: CountVisibility): CountVisibility {
	const currentIndex = COUNT_VISIBILITY_ORDER.indexOf(value);
	return COUNT_VISIBILITY_ORDER[(currentIndex + 1) % COUNT_VISIBILITY_ORDER.length]!;
}

export function getCountVisibilityLabel(value: CountVisibility): string {
	switch (value) {
		case 'pinned':
			return 'Count pinned';
		case 'hidden':
			return 'Count hidden';
		default:
			return 'Count shown';
	}
}
