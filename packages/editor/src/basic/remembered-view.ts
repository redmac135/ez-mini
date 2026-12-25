/** Source is the editor, marks and all. Rendered is for reading, with the marks hidden. */
export type EditorView = 'source' | 'rendered';

/**
 * The view an app opens text in: the one last switched to on this device. Read synchronously, so
 * the first draw is already the right one.
 */
export function rememberedView(app: string): EditorView {
	try {
		return localStorage.getItem(`${app}-view`) === 'rendered' ? 'rendered' : 'source';
	} catch {
		return 'source';
	}
}

export function rememberView(app: string, view: EditorView) {
	try {
		localStorage.setItem(`${app}-view`, view);
	} catch {
		// Kept for this visit only.
	}
}
