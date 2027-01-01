import { invoke } from '@tauri-apps/api/core';

/** The closing window waits, hidden, until `save` is done. */
export function onWindowClose(save: () => Promise<unknown>) {
	const close = () => void save().finally(() => invoke('close'));
	window.addEventListener('blank:close', close);
	return () => window.removeEventListener('blank:close', close);
}
