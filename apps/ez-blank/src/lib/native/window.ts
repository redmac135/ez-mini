import { invoke } from '@tauri-apps/api/core';
import type { ThemeMode } from '../editor/core/preferences';

/** The title bar takes the page's theme, and the next start opens in it. */
export function setWindowTheme(theme: ThemeMode) {
	void invoke('set_theme', { theme }).catch(() => {});
}

/** An iPhone zooms in on a small field when it is tapped, and the page would stay that size. */
export function keepPageSize() {
	const viewport = document.querySelector<HTMLMetaElement>('meta[name=viewport]');
	if (viewport) viewport.content += ', maximum-scale=1';
}

/** The closing window waits, hidden, until `save` is done. */
export function onWindowClose(save: () => Promise<unknown>) {
	const close = () => void save().finally(() => invoke('close'));
	window.addEventListener('blank:close', close);
	return () => window.removeEventListener('blank:close', close);
}
