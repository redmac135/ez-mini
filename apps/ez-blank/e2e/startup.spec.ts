import { expect, test, type Page } from 'playwright/test';
import * as Y from 'yjs';

const IDB_MODE_KEY = 'test-indexeddb-mode';

test.beforeEach(async ({ page }) => {
	await page.route('http://localhost:1350/v1/**', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({ activeSession: null, sessions: [] })
		})
	);
	await page.addInitScript((modeKey) => {
		const target = window as unknown as {
			openStoredDatabase: () => IDBOpenDBRequest;
			releaseIndexedDb: () => void;
		};
		const open = IDBFactory.prototype.open;
		const released = new Promise<void>((resolve) => (target.releaseIndexedDb = resolve));
		target.openStoredDatabase = () => open.call(indexedDB, 'blank');

		// One failed page read on an open database, so that a later read succeeds.
		const transaction = IDBDatabase.prototype.transaction;
		let failedOnce = false;
		IDBDatabase.prototype.transaction = function (stores, mode, options) {
			if (!failedOnce && sessionStorage.getItem(modeKey) === 'fail-once' && Array.isArray(stores)) {
				failedOnce = true;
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

test('the editor is usable while IndexedDB loads and early text cannot replace saved pages', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await reloadWithIndexedDb(page, 'delay');

	await expect(editor).toBeVisible({ timeout: 5000 });
	await editor.pressSequentially('Typed while loading');
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	const darkMode = page.getByRole('button', { name: 'Dark mode' });
	await expect(darkMode).toBeDisabled();
	await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
	expect(await readStored(page)).toEqual(stored);

	await releaseIndexedDb(page);

	await expect(darkMode).toBeEnabled();
	// The early text stays on screen, in its own page beside the saved one.
	await expect(editor).toHaveText('Typed while loading');
	await expect
		.poll(async () => (await readStored(page)).contents)
		.toEqual(['Saved before reload', 'Typed while loading']);
	await editor.press('End');
	await editor.pressSequentially('!');
	await expect
		.poll(async () => (await readStored(page)).contents)
		.toEqual(['Saved before reload', 'Typed while loading!']);

	await reloadWithIndexedDb(page, null);
	await expect(editor).toHaveText('Typed while loading!');
	await openPages(page);
	await page.getByRole('button', { name: 'Saved before reload', exact: true }).click();
	await expect(editor).toHaveText('Saved before reload');
});

test('a delayed load without early edits shows the saved page', async ({ page }) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await reloadWithIndexedDb(page, 'delay');
	await expect(editor).toBeVisible({ timeout: 5000 });
	await expect(editor).toHaveText('');

	await releaseIndexedDb(page);

	await expect(editor).toHaveText('Saved before reload');
	await expect.poll(() => readStored(page)).toEqual(stored);
});

test('text a signed-in user types while IndexedDB loads stays on screen and syncs to the account', async ({
	page
}) => {
	const account = {
		sessionId: 'session-a',
		userId: 'user-a',
		email: 'a@example.test',
		username: 'A',
		createdAt: 1,
		lastUsedAt: 2,
		active: true
	};
	const pushed: { user_id: string; content: string }[] = [];
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname.endsWith('/auth/session') || url.pathname.endsWith('/auth/accounts')) {
			await route.fulfill({ json: { activeSession: account, sessions: [account] } });
		} else if (url.pathname.endsWith('/pages/sync') && route.request().method() === 'GET') {
			await route.fulfill({ json: { pages: [], cursor: '0' } });
		} else if (url.pathname.endsWith('/pages/sync') && route.request().method() === 'POST') {
			const payload = route.request().postDataJSON();
			pushed.push(payload);
			await route.fulfill({ json: { conflict: false, page: { ...payload, revision: 1 } } });
		} else if (url.pathname.endsWith('/pages/shared')) {
			await route.fulfill({ json: { pages: [] } });
		} else {
			await route.fulfill({ json: null });
		}
	});
	await page.reload();
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(page.getByRole('button', { name: 'Open editor settings' })).toBeVisible();
	// The next startup reads this cache to know the user before the session check answers.
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('blank-last-auth-session')))
		.toContain('user-a');
	await reloadWithIndexedDb(page, 'delay');

	await expect(editor).toBeVisible({ timeout: 5000 });
	await editor.pressSequentially('Typed while loading');
	await releaseIndexedDb(page);

	await expect
		.poll(() => pushed.map((entry) => [entry.user_id, entry.content]), { timeout: 10000 })
		.toContainEqual(['user-a', 'Typed while loading']);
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
	await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
	expect(await readStored(page)).toEqual(stored);

	await reloadWithIndexedDb(page, null);
	await expect(editor).toHaveText('Saved before reload');
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('editing stays off after a failed read, so a later successful read saves nothing new', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	let answerSession = () => {};
	const sessionAnswered = new Promise<void>((resolve) => (answerSession = resolve));
	await page.route('http://localhost:1350/v1/auth/session', async (route) => {
		await sessionAnswered;
		await route.fulfill({ json: { activeSession: null, sessions: [] } });
	});
	await reloadWithIndexedDb(page, 'fail-once');

	await expect(page.getByRole('alert')).toContainText("Couldn't read your saved pages");
	await editor.click();
	await page.keyboard.type('Typed after the failure');
	await page.keyboard.press('Control+Shift+N');
	await openPages(page);
	await expect(page.getByRole('button', { name: 'New page' })).toBeDisabled();
	await expect(page.getByRole('button', { name: /^Page menu for/ })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// The session check answers, and this time storage can be read.
	answerSession();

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
			json: {
				page_id: sharedPageId,
				role: 'edit',
				enabled: true,
				revision: 1,
				head_seq: '0',
				compacted_seq: '0',
				snapshot,
				updates: []
			}
		});
	});
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await page.evaluate((key) => sessionStorage.setItem(key, 'fail'), IDB_MODE_KEY);
	await page.goto('/bob-marley/trip-plans?access=edit');

	await expect(page.getByText("Couldn't read your saved pages")).toBeVisible();
	await expect(editor).toHaveText(sharedContent, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await openPages(page);
	await expect(page.getByRole('button', { name: 'Close pages' }).first()).toBeVisible();
	await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));

	expect(docWrites).toEqual([]);
	expect(await readStored(page)).toEqual(stored);
});

async function savePage(page: Page, content: string) {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await editor.fill(content);
	await expect.poll(async () => (await readStored(page)).contents).toEqual([content]);
	return editor;
}

async function reloadWithIndexedDb(page: Page, mode: 'delay' | 'fail' | 'fail-once' | null) {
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

/** Reads the database directly, bypassing the delayed or failing open the app sees. */
async function readStored(page: Page) {
	return page.evaluate(async () => {
		const request = (
			window as unknown as { openStoredDatabase: () => IDBOpenDBRequest }
		).openStoredDatabase();
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const getAll = <T>(store: string) =>
			new Promise<T[]>((resolve, reject) => {
				const query = db.transaction(store).objectStore(store).getAll();
				query.onsuccess = () => resolve(query.result as T[]);
				query.onerror = () => reject(query.error);
			});
		const pages = await getAll<{ content: string; createdAt: string }>('pages');
		const settings = await getAll<{ key: string; value: unknown }>('settings');
		db.close();
		return {
			contents: pages
				.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
				.map((entry) => entry.content),
			settings: settings.map(({ key, value }) => ({ key, value }))
		};
	});
}
