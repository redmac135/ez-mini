import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from 'playwright/test';
import * as Y from 'yjs';

// Exercise the exact packaged HTML in an isolated browser profile. The native WebDriver smoke
// separately checks the real system WebView; this check remains quick on every OS.
const root = fileURLToPath(new URL('../build-tauri/', import.meta.url));
const mime = {
	'.html': 'text/html',
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.wasm': 'application/wasm'
};
const server = createServer(async (req, res) => {
	try {
		const pathname = new URL(req.url, 'http://localhost').pathname;
		const file = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
		if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error('Invalid path');
		res.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
		res.end(await readFile(file));
	} catch {
		res.writeHead(404).end();
	}
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'blank-native-browser-'));
let context;
const text = 'Native preview offline persistence';
const config = {
	headless: true,
	...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
		? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
		: {})
};
const remote = [];
try {
	async function launch() {
		context = await chromium.launchPersistentContext(profile, config);
		await context.route('**/*', async (route) => {
			if (
				route
					.request()
					.url()
					.startsWith(origin + '/')
			)
				await route.continue();
			else {
				remote.push(route.request().url());
				await route.abort();
			}
		});
		const page = context.pages()[0] ?? (await context.newPage());
		await page.goto(origin);
		return page;
	}
	async function storedText(page) {
		const rows = await page.evaluate(
			() =>
				new Promise((resolve, reject) => {
					const request = indexedDB.open('blank-pages');
					request.onerror = () => reject(request.error);
					request.onsuccess = () => {
						const db = request.result;
						if (!db.objectStoreNames.contains('updates')) {
							db.close();
							resolve([]);
							return;
						}
						const transaction = db.transaction('updates', 'readonly');
						const updates = transaction.objectStore('updates').getAll();
						transaction.oncomplete = () => {
							db.close();
							resolve(updates.result.map((row) => Array.from(row.update)));
						};
						transaction.onerror = () => reject(transaction.error);
					};
				})
		);
		const doc = new Y.Doc();
		for (const row of rows) Y.applyUpdate(doc, Uint8Array.from(row));
		const value = doc.getText('content').toString();
		doc.destroy();
		return value;
	}
	let page = await launch();
	let editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await expect(page.getByText('Native preview · local only')).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => indexedDB.databases()))
		.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'blank-pages' })]));
	await context.setOffline(true);
	await editor.fill(text);
	await expect.poll(() => storedText(page)).toBe(text);
	assert.equal(
		await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length)),
		0
	);
	await context.close();
	context = undefined;
	page = await launch();
	editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(text);
	await expect.poll(() => storedText(page)).toBe(text);
	assert.deepEqual(remote, []);
	console.log(
		'Native frontend: offline edit persisted in Yjs IndexedDB across browser restarts; no remote requests.'
	);
} finally {
	await context?.close();
	await new Promise((resolve) => server.close(resolve));
	await rm(profile, { recursive: true, force: true });
}
