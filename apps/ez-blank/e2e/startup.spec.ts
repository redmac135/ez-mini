import { expect, test, type Page } from 'playwright/test';
import * as Y from 'yjs';
import { FakeServer, accountA, rememberSignIn } from './support/fake-server';

// Start-up never waits for IndexedDB or the network: the editor shows at once, from the last
// picture of the page this browser showed, and what is typed before the device answers is
// kept. When the device's storage cannot be read, nothing is presented as a new, empty set
// of pages and nothing is written over the saved ones.

const IDB_MODE_KEY = 'test-indexeddb-mode';

test.beforeEach(async ({ page }) => {
	await page.route('http://localhost:1350/v1/**', (route) =>
		route.fulfill({ json: { activeSession: null, sessions: [] } })
	);
	await page.addInitScript((modeKey) => {
		const target = window as unknown as {
			openStoredDatabase: () => IDBOpenDBRequest;
			releaseIndexedDb: () => void;
		};
		const open = IDBFactory.prototype.open;
		const released = new Promise<void>((resolve) => (target.releaseIndexedDb = resolve));
		target.openStoredDatabase = () => open.call(indexedDB, 'blank-pages');

		// Reads of pages fail on an open database until the test lets them succeed.
		const transaction = IDBDatabase.prototype.transaction;
		IDBDatabase.prototype.transaction = function (stores, mode, options) {
			if (
				sessionStorage.getItem(modeKey) === 'fail-reads' &&
				Array.isArray(stores) &&
				stores.includes('updates')
			) {
				throw new DOMException('Test read failure', 'UnknownError');
			}
			return transaction.call(this, stores, mode, options);
		};

		IDBFactory.prototype.open = function (name, version) {
			const mode = sessionStorage.getItem(modeKey);
			if (mode === 'fail') throw new DOMException('Test read failure', 'UnknownError');
			const request = open.call(this, name, version);
			if (mode === 'delay') {
				Object.defineProperty(request, 'onsuccess', {
					set(handler: (event: Event) => void) {
						request.addEventListener('success', (event) => {
							void released.then(() => handler.call(request, event));
						});
					}
				});
			}
			return request;
		};
	}, IDB_MODE_KEY);
	await page.goto('/');
});

test('the saved page shows at once while IndexedDB loads, and early typing lands in it', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await reloadWithIndexedDb(page, 'delay');

	// Shown from the picture before the device answers.
	await expect(editor).toHaveText('Saved before reload');
	await editor.click();
	await editor.press('End');
	await editor.pressSequentially(', typed while loading');
	await expect(page.getByRole('alert')).toContainText('still loading');
	await openSettings(page);
	await expect(page.getByRole('button', { name: 'Dark mode' })).toBeDisabled();
	await page.keyboard.press('Escape');
	expect(await readStored(page)).toEqual(stored);

	await releaseIndexedDb(page);

	await expect(editor).toHaveText('Saved before reload, typed while loading');
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.text))
		.toEqual(['Saved before reload, typed while loading']);
	await reloadWithIndexedDb(page, null);
	await expect(editor).toHaveText('Saved before reload, typed while loading');
});

test('the last page is in the first paint, before the app has run, where the editor then shows it', async ({
	page
}) => {
	await savePage(page, '# Shopping\nMilk and a **long** line that wraps, '.padEnd(200, 'word '));
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('blank:last-page:anonymous')))
		.toContain('Shopping');
	const place = (selector: string) =>
		page
			.locator(selector)
			.evaluateAll((lines) => lines.map((line) => line.getBoundingClientRect().toJSON()));

	let run = () => {};
	const running = new Promise<void>((resolve) => (run = resolve));
	await page.route('**/*', async (route) => {
		if (route.request().resourceType() === 'script') await running;
		await route.fallback();
	});
	await page.reload({ waitUntil: 'commit' });
	await expect(page.locator('.last-page')).toContainText('Shopping');
	const pictured = await place('.last-page > div');
	expect(pictured).toHaveLength(2);

	run();
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toContainText('Shopping');
	await expect(page.locator('.last-page')).toHaveCount(0);
	expect(await place('.editable .line')).toEqual(pictured);
});

test('a page that opens in the rendered view never shows its marks on the way', async ({
	page
}) => {
	await savePage(page, '# Shopping\nMilk');
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('blank:last-page:anonymous')))
		.toContain('Shopping');
	await page.keyboard.press('Control+e');
	await expect(page.locator('.rendered h1')).toHaveText('Shopping');

	let run = () => {};
	const running = new Promise<void>((resolve) => (run = resolve));
	await page.route('**/*', async (route) => {
		if (route.request().resourceType() === 'script') await running;
		await route.fallback();
	});
	await page.reload({ waitUntil: 'commit' });
	await expect(page.locator('.last-page')).toBeAttached();
	await page.waitForFunction(() => document.readyState !== 'loading');
	await expect(page.locator('.last-page')).toBeEmpty();

	run();
	await expect(page.locator('.rendered h1')).toHaveText('Shopping');
});

test('a first visit can type before IndexedDB answers, and the text becomes a saved page', async ({
	page
}) => {
	await reloadWithIndexedDb(page, 'delay');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await editor.pressSequentially('Typed before the device answered');
	await releaseIndexedDb(page);
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.text))
		.toEqual(['Typed before the device answered']);
	await expect(editor).toHaveText('Typed before the device answered');
	await editor.pressSequentially('!');
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.text))
		.toEqual(['Typed before the device answered!']);
});

test('a first visit keeps one editor through start-up, so text typed at once is not discarded with it', async ({
	page
}) => {
	await reloadWithIndexedDb(page, 'delay');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await editor.evaluate((element) => element.setAttribute('data-test-first-editor', ''));
	await editor.fill('# Typed at once');
	await releaseIndexedDb(page);
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.text))
		.toEqual(['# Typed at once']);
	await expect(editor).toHaveText('# Typed at once');
	// A remounted editor is a new element: the earlier one, and what was typed in it, is gone.
	await expect(editor).toHaveAttribute('data-test-first-editor', '');
});

test('text a signed-in user types while IndexedDB loads stays on screen and syncs to the account', async ({
	page,
	context
}) => {
	const server = new FakeServer();
	await page.unrouteAll({ behavior: 'ignoreErrors' });
	await server.attach(context, [accountA]);
	await rememberSignIn(context, accountA);
	await reloadWithIndexedDb(page, 'delay');

	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await editor.pressSequentially('Typed while loading');
	await releaseIndexedDb(page);

	await expect
		.poll(() => [...server.pages.values()].map((entry) => [entry.owner, server.text(entry.id)]), {
			timeout: 15000
		})
		.toEqual([[accountA.userId, 'Typed while loading']]);
	await expect(editor).toHaveText('Typed while loading');
});

test('a failed read is not presented as a new page and leaves saved content alone', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await reloadWithIndexedDb(page, 'fail');

	await expect(page.getByRole('alert')).toContainText("Couldn't read your saved pages");
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await openPages(page);
	await expect(page.getByRole('button', { name: 'New page' })).toBeDisabled();
	await page.keyboard.press('Escape');
	expect(await readStored(page)).toEqual(stored);

	await reloadWithIndexedDb(page, null);
	await expect(editor).toHaveText('Saved before reload');
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('editing stays off while reads fail, and a later successful read shows the saved page and saves nothing new', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await reloadWithIndexedDb(page, 'fail-reads');

	await expect(page.getByRole('alert')).toContainText("Couldn't read your saved pages");
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await editor.click();
	await page.keyboard.type('Typed after the failure');
	await page.keyboard.press('Control+Shift+N');
	await openPages(page);
	await expect(page.getByRole('button', { name: 'New page' })).toBeDisabled();
	await expect(page.getByRole('button', { name: /^Page menu for/ })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// Storage can be read again; the tab reads it when it is looked at.
	await page.evaluate((key) => sessionStorage.removeItem(key), IDB_MODE_KEY);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));

	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(editor).toHaveText('Saved before reload');
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	expect(await readStored(page)).toEqual(stored);
});

test('after a failed read a shared link still opens read-only and nothing is written', async ({
	page
}) => {
	const sharedContent = 'A train and a ferry';
	const sharedPageId = '57b177d2-4a84-42df-873d-dbb8e45def49';
	const doc = new Y.Doc();
	doc.getText('content').insert(0, sharedContent);
	const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
	const docWrites: string[] = [];
	await page.route('http://localhost:1350/v1/links/**', async (route) => {
		const request = route.request();
		const { pathname } = new URL(request.url());
		if (pathname === '/v1/links/resolve') {
			return route.fulfill({
				json: {
					page_id: sharedPageId,
					role: 'edit',
					title: 'Trip plans',
					content: sharedContent,
					revision: 1,
					updated_at: '2026-06-01T00:00:00.000Z',
					crdt_enabled: true,
					username_slug: 'bob-marley',
					page_slug: 'trip-plans'
				}
			});
		}
		if (request.method() !== 'GET') {
			docWrites.push(pathname);
			return route.fulfill({ json: { seq: '1', revision: 2 } });
		}
		return route.fulfill({
			json: { page_id: sharedPageId, role: 'edit', head_seq: '1', snapshot, updates: [] }
		});
	});
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await page.evaluate((key) => sessionStorage.setItem(key, 'fail'), IDB_MODE_KEY);
	await page.goto('/bob-marley/trip-plans');

	await expect(page.getByText("Couldn't read your saved pages")).toBeVisible();
	await expect(editor).toHaveText(sharedContent, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await openPages(page);
	await expect(page.getByRole('button', { name: 'Close pages' }).first()).toBeVisible();

	expect(docWrites).toEqual([]);
	expect(await readStored(page)).toEqual(stored);
});

test('a page left alone does nothing: no timer keeps running and nothing is drawn', async ({
	page
}) => {
	await page.addInitScript(() => {
		const counts = window as unknown as { scheduled: number };
		counts.scheduled = 0;
		for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame'] as const) {
			const schedule = window[name] as (...args: unknown[]) => number;
			(window as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
				counts.scheduled += 1;
				return schedule.apply(window, args);
			};
		}
	});
	await page.reload();
	await savePage(page, 'Left alone');
	const scheduled = () =>
		page.evaluate(() => (window as unknown as { scheduled: number }).scheduled);
	// What typing set off (saving, the picture of the page, the sidebar) ends by itself.
	await expect(async () => {
		const before = await scheduled();
		await page.waitForTimeout(1500);
		expect(await scheduled()).toBe(before);
	}).toPass({ timeout: 15_000 });
});

async function savePage(page: Page, content: string) {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await editor.fill(content);
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.text))
		.toEqual([content]);
	return editor;
}

async function reloadWithIndexedDb(page: Page, mode: 'delay' | 'fail' | 'fail-reads' | null) {
	await page.evaluate(
		([key, value]) => {
			if (value) sessionStorage.setItem(key!, value);
			else sessionStorage.removeItem(key!);
		},
		[IDB_MODE_KEY, mode]
	);
	await page.reload();
}

async function releaseIndexedDb(page: Page) {
	await page.evaluate(() =>
		(window as unknown as { releaseIndexedDb: () => void }).releaseIndexedDb()
	);
}

async function openPages(page: Page) {
	// The chrome hides itself again shortly after the pointer reveals it.
	await expect(async () => {
		await page.mouse.move(20, 20);
		await page.mouse.move(10, 10);
		await page.getByRole('button', { name: 'Open pages' }).click({ timeout: 1000 });
	}).toPass();
}

async function openSettings(page: Page) {
	await expect(async () => {
		await page.mouse.move(400, 20);
		await page.mouse.move(380, 10);
		await page.getByRole('button', { name: 'Open editor settings' }).click({ timeout: 1000 });
	}).toPass();
}

/** Reads the device's pages directly, bypassing the delayed or failing open the app sees. */
async function readStored(page: Page) {
	const raw = await page.evaluate(async () => {
		const request = (
			window as unknown as { openStoredDatabase: () => IDBOpenDBRequest }
		).openStoredDatabase();
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		if (!db.objectStoreNames.contains('pages')) {
			db.close();
			return { metas: [], rows: [] };
		}
		const getAll = <T>(store: string) =>
			new Promise<T[]>((resolve, reject) => {
				const query = db.transaction(store).objectStore(store).getAll();
				query.onsuccess = () => resolve(query.result as T[]);
				query.onerror = () => reject(query.error);
			});
		const metas = await getAll<{ id: string; createdAt: string; deletedAt: string | null }>(
			'pages'
		);
		const rows = await getAll<{ pageId: string; update: Uint8Array }>('updates');
		db.close();
		return {
			metas: metas.map(({ id, createdAt, deletedAt }) => ({ id, createdAt, deletedAt })),
			rows: rows.map(({ pageId, update }) => ({ pageId, update: [...update] }))
		};
	});
	return raw.metas
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
		.map((meta) => {
			const doc = new Y.Doc();
			for (const row of raw.rows.filter((entry) => entry.pageId === meta.id)) {
				Y.applyUpdate(doc, new Uint8Array(row.update));
			}
			const text = doc.getText('content').toString();
			doc.destroy();
			return { id: meta.id, deletedAt: meta.deletedAt, text };
		});
}
