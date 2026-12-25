import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const root = new URL('../build-tauri/', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
assert(!html.includes('serviceWorker'));
assert(!html.includes('service-worker.js'));
assert(!html.includes('manifest.webmanifest'));
assert(!html.includes('fonts.googleapis.com'));
const assets = [...html.matchAll(/["']([^"'\s]*\/_app\/immutable\/[^"'\s]+)["']/g)].map(
	(match) => match[1]
);
assert(assets.some((asset) => asset.endsWith('.js')));
assert(assets.some((asset) => asset.endsWith('.css')));
for (const asset of new Set(assets)) {
	assert(asset.startsWith('/_app/immutable/'), asset);
	assert((await stat(new URL(asset.slice(1), root))).isFile(), asset);
}
for (const [, font] of html.matchAll(/url\('\/(fonts\/[^']+)'\)/g)) {
	assert((await stat(new URL(font, root))).isFile(), font);
}
await assert.rejects(stat(new URL('service-worker.js', root)), { code: 'ENOENT' });
console.log('Native shell has local JS/CSS and no PWA worker or remote fonts.');
