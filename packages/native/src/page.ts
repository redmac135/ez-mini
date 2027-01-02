import { invoke } from '@tauri-apps/api/core';

/** The title bar or the phone's own parts take the page's theme, and the next start opens in it. */
export function setWindowTheme(theme: 'light' | 'dark') {
	void invoke('set_theme', { theme }).catch(() => {});
}

/** An iPhone zooms in on a small field when it is tapped, and the page would stay that size. */
export function keepPageSize() {
	const viewport = document.querySelector<HTMLMetaElement>('meta[name=viewport]');
	if (viewport) viewport.content += ', maximum-scale=1';
}

/**
 * Runs `work` as if a tap had asked for it. iOS opens the photo menu for nothing less, and a finger
 * that slid or stayed down is no tap to it (packages/native/rust/src/ios/gesture.rs).
 */
export function asGesture(work: () => void) {
	window.addEventListener('ez:gesture', work, { once: true });
	void invoke('as_gesture').catch(() => window.removeEventListener('ez:gesture', work));
}
