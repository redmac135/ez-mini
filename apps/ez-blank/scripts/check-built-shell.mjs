import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { brotliCompressSync } from 'node:zlib';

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

// The first paint waits for the page's own files only: another server can be slow or out of reach.
const shell = await readFile(new URL('index.html', build), 'utf8');
const outside = [
	...shell.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="(?:https?:)?\/\/[^"]*"/g)
];
assert.deepEqual(
	outside.map(([tag]) => tag),
	[],
	'index.html loads a file from another server, which the first paint would wait for'
);

// Everything Blank reads and runs before the page can be typed in, as sent over the network. If
// this fails, load the new code when it is first used (`await import(...)`), or raise the budget
// in the same pull request and say what the extra buys.
const START_BUDGET_KB = 160;
const startFiles = new Set(shell.match(/\/_app\/immutable\/[^"'\s]+\.(?:js|css)/g));
let startBytes = brotliCompressSync(shell).length;
for (const file of startFiles) {
	startBytes += brotliCompressSync(await readFile(new URL('.' + file, build))).length;
}
const startKb = Math.round(startBytes / 102.4) / 10;
console.log(`Blank starts from ${startKb} KB (budget ${START_BUDGET_KB} KB).`);
assert(
	startKb <= START_BUDGET_KB,
	`Blank's start grew to ${startKb} KB, over its budget of ${START_BUDGET_KB} KB`
);

console.log('Blank built shells resolve CSS, JS and service worker assets at nested routes.');
