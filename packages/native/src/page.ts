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
 * iOS slides the whole page up to show the caret above its keyboard, and the top bar goes with it.
 * What then reaches the top of the screen would show behind the clock, so this covers it there.
 */
export function keepClockClear() {
	const viewport = window.visualViewport;
	if (!viewport) return;
	const cover = document.createElement('div');
	cover.hidden = true;
	cover.style.cssText =
		'position: fixed; inset: 0 0 auto; z-index: 2000; height: env(safe-area-inset-top);' +
		'background-color: var(--color-bg); pointer-events: none';
	document.body.append(cover);
	const follow = () => {
		cover.hidden = viewport.offsetTop < 1;
		cover.style.top = `${viewport.offsetTop}px`;
	};
	viewport.addEventListener('resize', follow);
	viewport.addEventListener('scroll', follow);
}

/**
 * Runs `work` as if a tap had asked for it. iOS opens the photo menu for nothing less, and a finger
 * that slid or stayed down is no tap to it (packages/native/rust/src/ios/gesture.rs).
 */
export function asGesture(work: () => void) {
	window.addEventListener('ez:gesture', work, { once: true });
	void invoke('as_gesture').catch(() => window.removeEventListener('ez:gesture', work));
}
