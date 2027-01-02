export { createNativeFetch } from './fetch.ts';
export { createBrowserOAuth } from './oauth.ts';
export { phoneLocation } from './location.ts';
export { asGesture, keepClockClear, keepPageSize, setWindowTheme } from './page.ts';

/** True in an installed app (src-tauri), false on a website. Vite drops the other side's code. */
export const NATIVE = import.meta.env.VITE_EZ_NATIVE === '1';
