import adapter from '@sveltejs/adapter-static';

const native = process.env.VITE_BLANK_NATIVE === '1';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		serviceWorker: { register: !native },
		// The root shell can be served at any public or unlisted page URL.
		paths: { relative: false },
		adapter: adapter({
			pages: native ? 'build-tauri' : 'build',
			assets: native ? 'build-tauri' : 'build',
			fallback: '200.html',
			precompress: false,
			strict: true
		})
	}
};

export default config;
