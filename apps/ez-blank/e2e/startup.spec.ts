import { expect, test, type Page } from 'playwright/test';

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
			holdReads: () => void;
			releaseReads: () => void;
			heldReads: number;
		};
		let reads: Promise<void> | null = null;
		let releaseReads = () => {};
		target.heldReads = 0;
		target.holdReads = () => {
			reads = new Promise<void>((resolve) => (releaseReads = resolve));
		};
		target.releaseReads = () => {
			reads = null;
			releaseReads();
		};
		const transaction = IDBDatabase.prototype.transaction;
		IDBDatabase.prototype.transaction = function (...args) {
			const result = transaction.apply(this, args);
			const held = reads;
			if (held && result.mode === 'readonly') {
				// The values are already read; only handing them to the app is delayed.
				Object.defineProperty(result, 'oncomplete', {
					set(handler: (event: Event) => void) {
						target.heldReads += 1;
						result.addEventListener('complete', (event) => {
							void held.then(() => handler.call(result, event));
						});
					}
				});
			}
			return result;
		};
		const open = IDBFactory.prototype.open;
		const released = new Promise<void>((resolve) => (target.releaseIndexedDb = resolve));
		target.openStoredDatabase = () => open.call(indexedDB, 'blank');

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
	await expect(page.getByText('Still loading your saved pages')).toBeVisible();
	await editor.pressSequentially('Typed while loading');
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Dark mode' }).click();
	await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
	expect(await readStored(page)).toEqual(stored);

	await releaseIndexedDb(page);

	await expect(page.getByText('Still loading your saved pages')).toHaveCount(0);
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

test('text typed while startup re-reads storage is not replaced by the older copy', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	let answerSession = () => {};
	const sessionAnswered = new Promise<void>((resolve) => (answerSession = resolve));
	await page.route('http://localhost:1350/v1/auth/session', async (route) => {
		await sessionAnswered;
		await route.fulfill({ json: { activeSession: null, sessions: [] } });
	});
	await page.reload();
	await expect(editor).toHaveText('Saved before reload');

	// The session check answers, and storage is read again while the user types.
	await page.evaluate(() => (window as unknown as { holdReads: () => void }).holdReads());
	answerSession();
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { heldReads: number }).heldReads))
		.toBeGreaterThan(0);
	await editor.press('Control+End');
	await editor.pressSequentially(' and after');
	await page.evaluate(() => (window as unknown as { releaseReads: () => void }).releaseReads());

	await expect
		.poll(async () => (await readStored(page)).contents)
		.toEqual(['Saved before reload and after']);
	await editor.pressSequentially('!');
	await expect(editor).toHaveText('Saved before reload and after!');
});

test('a failed read is not presented as a new page and leaves saved content alone', async ({
	page
}) => {
	const editor = await savePage(page, 'Saved before reload');
	const stored = await readStored(page);
	await reloadWithIndexedDb(page, 'fail');

	await expect(page.getByRole('alert')).toContainText("Couldn't read your saved pages");
	await editor.pressSequentially('Typed after the failure');
	await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
	expect(await readStored(page)).toEqual(stored);

	await reloadWithIndexedDb(page, null);
	await expect(editor).toHaveText('Saved before reload');
	await expect(page.getByRole('alert')).toHaveCount(0);
});

async function savePage(page: Page, content: string) {
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await editor.fill(content);
	await expect.poll(async () => (await readStored(page)).contents).toEqual([content]);
	return editor;
}

async function reloadWithIndexedDb(page: Page, mode: 'delay' | 'fail' | null) {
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
