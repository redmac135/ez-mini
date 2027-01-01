import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Run from the app's folder, after its build.
const root = pathToFileURL(`${process.cwd()}/build-tauri/`);
const html = await readFile(new URL('index.html', root), 'utf8');
assert(!html.includes('serviceWorker'));
assert(!html.includes('service-worker.js'));
assert(!html.includes('fonts.googleapis.com'));
const assets = [...html.matchAll(/["']([^"'\s]*\/_app\/immutable\/[^"'\s]+)["']/g)].map(
	(match) => match[1]
);
assert(assets.some((asset) => asset.endsWith('.js')));
assert(assets.some((asset) => asset.endsWith('.css')));
for (const asset of new Set(assets)) {
	assert.match(asset, /^\.?\/_app\/immutable\//);
	assert((await stat(new URL(asset.replace(/^\.?\//, ''), root))).isFile(), asset);
}
await assert.rejects(stat(new URL('service-worker.js', root)), { code: 'ENOENT' });
console.log('Native shell has local JS/CSS and no PWA worker or remote fonts.');
