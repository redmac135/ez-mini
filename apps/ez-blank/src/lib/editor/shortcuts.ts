/**
 * Keyboard shortcuts for Blank's own actions, and the bindings a person can change on the
 * Keyboard shortcuts page (issue #53).
 *
 * A binding is a chord written like `Mod+Shift+S`, where `Mod` is Ctrl on Windows and Linux
 * and Cmd on macOS (either one is accepted). Every binding needs Mod, so a shortcut can never
 * take a key that types text. Alt-modified chords belong to the browser or the system.
 */

export type AppShortcut = 'sync' | 'export-pdf' | 'search' | 'toggle-pages' | 'new-page' | 'vim';

export type Keybindings = Record<AppShortcut, string | null>;

export const SHORTCUT_ACTIONS: ReadonlyArray<{ id: AppShortcut; label: string }> = [
	{ id: 'search', label: 'Search pages' },
	{ id: 'toggle-pages', label: 'Open or close the pages sidebar' },
	{ id: 'new-page', label: 'New page' },
	{ id: 'sync', label: 'Sync now' },
	{ id: 'export-pdf', label: 'Export PDF' },
	{ id: 'vim', label: 'Turn Vim mode on or off' }
];

export const DEFAULT_KEYBINDINGS: Keybindings = {
	search: 'Mod+K',
	'toggle-pages': 'Mod+\\',
	'new-page': 'Mod+Shift+N',
	sync: 'Mod+S',
	'export-pdf': 'Mod+P',
	vim: null
};

/** These still work while a dialog is open, and always replace the browser's save and print. */
export const GLOBAL_SHORTCUTS: ReadonlySet<AppShortcut> = new Set(['sync', 'export-pdf']);

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'CapsLock', 'OS']);
const CHORD = /^Mod\+(Shift\+)?(\+|[^+\s]+)$/;

/** The chord a key press makes, or null when it cannot be a shortcut. */
export function chordFor(event: KeyLike): string | null {
	if ((!event.ctrlKey && !event.metaKey) || event.altKey) return null;
	if (!event.key || MODIFIER_KEYS.has(event.key) || event.key === 'Dead') return null;
	const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
	return `Mod+${event.shiftKey ? 'Shift+' : ''}${key}`;
}

/** The action a key press asks for under these bindings. */
export function appShortcutFor(
	event: KeyLike,
	bindings: Keybindings = DEFAULT_KEYBINDINGS
): AppShortcut | null {
	const chord = chordFor(event);
	if (!chord) return null;
	for (const { id } of SHORTCUT_ACTIONS) {
		if (bindings[id] === chord) return id;
	}
	// Ctrl+Shift+S stays a sync chord while sync keeps its default: it was the binding before
	// plain Ctrl+S.
	if (chord === 'Mod+Shift+S' && bindings.sync === DEFAULT_KEYBINDINGS.sync) return 'sync';
	return null;
}

/** Saved bindings, with defaults for anything missing and nothing that is not a chord. */
export function normalizeKeybindings(value: unknown): Keybindings {
	const saved = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
	const result = { ...DEFAULT_KEYBINDINGS };
	for (const { id } of SHORTCUT_ACTIONS) {
		const binding = saved[id];
		if (binding === null) result[id] = null;
		else if (typeof binding === 'string' && CHORD.test(binding)) result[id] = binding;
	}
	return result;
}

/** Gives `action` the chord, taking it away from any other action that had it. */
export function rebind(
	bindings: Keybindings,
	action: AppShortcut,
	chord: string | null
): Keybindings {
	const next = { ...bindings };
	if (chord) {
		for (const { id } of SHORTCUT_ACTIONS) if (next[id] === chord) next[id] = null;
	}
	next[action] = chord;
	return next;
}

/** A chord as people read it on this device: Ctrl+K, or ⌘K on a Mac. */
export function describeChord(chord: string | null, mac = false) {
	if (!chord) return 'None';
	const match = CHORD.exec(chord);
	if (!match) return chord;
	const names = [mac ? '⌘' : 'Ctrl', ...(match[1] ? [mac ? '⇧' : 'Shift'] : []), match[2]!];
	return mac ? names.join('') : names.join('+');
}
