/** True in the installed app (src-tauri), false on the website. Vite drops the other side's code. */
export const NATIVE = import.meta.env.VITE_BLANK_NATIVE === '1';

/** Where pages live on the web, which the installed app's own address is not. */
export const WEB_ORIGIN = 'https://blank.ethanzhao.ca';
