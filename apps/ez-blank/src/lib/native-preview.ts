/** Native builds are deliberately local-only until device authentication is implemented. */
export const NATIVE_PREVIEW = import.meta.env.VITE_BLANK_NATIVE === '1';
export const NATIVE_PREVIEW_NOTICE =
	'Native preview: notes stay on this device. Sync and sharing are not enabled yet.';
