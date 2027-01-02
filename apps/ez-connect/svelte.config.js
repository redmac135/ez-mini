import adapter from '@sveltejs/adapter-static';

const native = process.env.VITE_EZ_NATIVE === '1';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		serviceWorker: { register: !native },
		adapter: adapter({
			pages: native ? 'build-tauri' : 'build',
			assets: native ? 'build-tauri' : 'build',
			fallback: undefined,
			precompress: false,
			strict: true
		})
	}
};

export default config;
