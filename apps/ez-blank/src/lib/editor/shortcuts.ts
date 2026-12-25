/**
 * Keyboard shortcuts for Blank's own actions. They are fixed: a chord is written like
 * `Mod+Shift+N`, where `Mod` is Ctrl on Windows and Linux and Cmd on macOS (either one is
 * accepted). Every chord needs Mod, so a shortcut never takes a key that types text, and
 * Alt-modified chords belong to the browser or the system.
 */

export type AppShortcut =
	| 'sync'
	| 'export-pdf'
	| 'search'
	| 'toggle-pages'
	| 'new-page'
	| 'switch-view';

const SHORTCUTS: ReadonlyArray<[chord: string, action: AppShortcut]> = [
	['Mod+K', 'search'],
	['Mod+\\', 'toggle-pages'],
	['Mod+Shift+N', 'new-page'],
	// As in Obsidian.
	['Mod+E', 'switch-view'],
	['Mod+S', 'sync'],
	// Ctrl+Shift+S was the sync chord before plain Ctrl+S, and still syncs.
	['Mod+Shift+S', 'sync'],
	['Mod+P', 'export-pdf']
];

/** These still work while a dialog is open, and always replace the browser's save and print. */
export const GLOBAL_SHORTCUTS: ReadonlySet<AppShortcut> = new Set(['sync', 'export-pdf']);

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'CapsLock', 'OS']);

/** The chord a key press makes, or null when it cannot be a shortcut. */
export function chordFor(event: KeyLike): string | null {
	if ((!event.ctrlKey && !event.metaKey) || event.altKey) return null;
	if (!event.key || MODIFIER_KEYS.has(event.key) || event.key === 'Dead') return null;
	const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
	return `Mod+${event.shiftKey ? 'Shift+' : ''}${key}`;
}

/** The action a key press asks for. */
export function appShortcutFor(event: KeyLike): AppShortcut | null {
	const chord = chordFor(event);
	if (!chord) return null;
	return SHORTCUTS.find(([shortcut]) => shortcut === chord)?.[1] ?? null;
}
