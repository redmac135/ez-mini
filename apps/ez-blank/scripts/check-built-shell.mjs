import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const build = new URL('../build/', import.meta.url);
const origin = 'https://blank.example';
const routes = ['/', '/example/shared-page', '/example/shared-page/'];

for (const name of ['index.html', '200.html']) {
	const html = await readFile(new URL(name, build), 'utf8');
	const assets = [...html.matchAll(/["']([^"'\s]*\/_app\/immutable\/[^"'\s]+)["']/g)].map(
		(match) => match[1]
	);
	assert(
		assets.some((asset) => asset.endsWith('.js')),
		name + ': missing JS references'
	);
	if (name === 'index.html') {
		assert(
			assets.some((asset) => asset.endsWith('.css')),
			name + ': missing CSS references'
		);
	}
	const worker = html.match(/["']([^"'\s]*service-worker\.js)["']/);
	assert(worker, name + ': missing service worker reference');

	// Pages can serve the root HTML as the SPA fallback at any nested share URL.
	// Its asset URLs and worker scope must resolve at the origin, not under the share route.
	for (const route of routes) {
		for (const asset of new Set([...assets, worker[1]])) {
			assert(asset.startsWith('/') && !asset.startsWith('//'), name + ': relative asset ' + asset);
			const url = new URL(asset, origin + route);
			assert.equal(url.origin, origin);
			assert(
				url.pathname.startsWith('/_app/immutable/') || url.pathname === '/service-worker.js',
				name + ': wrong asset path ' + url.pathname
			);
			assert((await stat(new URL(url.pathname.slice(1), build))).isFile());
		}
	}
}

console.log('Blank built shells resolve CSS, JS and service worker assets at nested routes.');
