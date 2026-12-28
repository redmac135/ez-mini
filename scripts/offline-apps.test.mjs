import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';

// An app with a web manifest can be installed, so it has to open offline and update like the
// others: through @ez/pwa. See docs/offline-and-updates.md.

const apps = new URL('../apps/', import.meta.url);
const installable = (await readdir(apps)).filter((name) =>
	existsSync(new URL(`${name}/static/manifest.webmanifest`, apps))
);

test('there are apps to check', () => {
	assert.ok(installable.length >= 5);
});

for (const directory of installable) {
	const name = directory.slice('ez-'.length);
	const read = (path) => readFile(new URL(`${directory}/${path}`, apps), 'utf8').catch(() => '');

	test(`${name} installs, with an icon and an address to open`, async () => {
		const manifest = JSON.parse(await read('static/manifest.webmanifest'));
		assert.equal(manifest.display, 'standalone');
		assert.equal(manifest.start_url, '/');
		assert.equal(manifest.name, name, 'the home screen shows the bare app name');
		assert.equal(manifest.short_name, name);
		for (const size of ['192x192', '512x512']) {
			const icon = manifest.icons.find(({ sizes }) => sizes === size);
			assert.ok(existsSync(new URL(`${directory}/static${icon.src}`, apps)), size);
		}
	});

	test(`${name} has its own icon for tabs and the home screen`, async () => {
		const html = await read('src/app.html');
		for (const file of ['favicon.svg', 'favicon-32x32.png', 'apple-touch-icon.png']) {
			assert.ok(html.includes(`%sveltekit.assets%/${file}`), file);
			const icon = await readFile(new URL(`${directory}/static/${file}`, apps));
			for (const other of installable.filter((entry) => entry !== directory)) {
				const theirs = await readFile(new URL(`${other}/static/${file}`, apps));
				assert.ok(!icon.equals(theirs), `${file} is the same as in ${other}`);
			}
		}
	});

	test(`${name} keeps itself on the device with the shared service worker`, async () => {
		const worker = await read('src/service-worker.ts');
		assert.match(worker, /import \{ serveOffline \} from '@ez\/pwa\/worker';/);
		assert.match(worker, new RegExp(`\\bapp: '${name}'`));
		assert.doesNotMatch(worker, /addEventListener/, 'what a worker does belongs in @ez/pwa');
		assert.doesNotMatch(await read('svelte.config.js'), /register:\s*false/);
	});

	test(`${name} is opened offline and updated by the browser tests`, async () => {
		const steps = await readFile(new URL('../e2e-offline/apps.ts', import.meta.url), 'utf8');
		assert.match(steps, new RegExp(`^\\t${name}: \\{$`, 'm'));
	});

	test(`${name} offers new versions with the shared notice`, async () => {
		assert.match(
			await read('src/routes/+page.svelte'),
			new RegExp(`<AppUpdate\\b[^>]*\\bapp="${name}"`)
		);
	});

	test(`${name} starts from its own files alone`, async () => {
		const html = await read('src/app.html');
		assert.match(html, /rel="manifest"/);
		assert.doesNotMatch(
			html,
			/(?:href|src)="(?:https?:)?\/\//,
			'another server is not there offline'
		);
		// SvelteKit then starts the app from a file that service workers aren't told about.
		for (const file of await readdir(new URL(`${directory}/src`, apps), { recursive: true })) {
			if (!/\.(ts|svelte)$/.test(file)) continue;
			assert.doesNotMatch(await read(`src/${file}`), /\$env\/dynamic\/public/, file);
		}
	});
}
