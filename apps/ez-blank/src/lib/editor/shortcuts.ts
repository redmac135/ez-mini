export type AppShortcut = 'sync' | 'export-pdf';

/** Ctrl on Windows and Linux, Cmd on macOS. Alt-modified chords belong to the browser or OS. */
export function appShortcutFor(
	event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>
): AppShortcut | null {
	if ((!event.ctrlKey && !event.metaKey) || event.altKey) return null;
	const key = event.key.toLowerCase();
	// Ctrl+Shift+S stays a sync chord: it was the binding before plain Ctrl+S.
	if (key === 's') return 'sync';
	if (key === 'p' && !event.shiftKey) return 'export-pdf';
	return null;
}
