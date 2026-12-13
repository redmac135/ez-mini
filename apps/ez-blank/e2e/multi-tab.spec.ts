import { expect, test } from 'playwright/test';
import {
	count,
	dropBroadcastNotices,
	editorOf,
	mockAnonymous,
	openPages,
	openSettings,
	readStored,
	shownText
} from './support/helpers';
import {
	FakeServer,
	accountA,
	accountB,
	storeLocalPages,
	summary,
	triggerSync
} from './support/fake-server';

// Regression coverage for issue #50: no edit may be lost between tabs of one browser, between
// accounts, or on the way out of an account. Every test uses synthetic pages and a fake API.

const PAGE = '57b177d2-4a84-42df-873d-dbb8e45def49';
const OTHER = '11111111-2222-4333-8444-555555555555';
const EARLY = '2099-01-01T00:00:00.000Z';
const LATE = '2099-06-01T00:00:00.000Z';

const allText = async (page: import('playwright/test').Page) =>
	(await readStored(page)).map((entry) => entry.content);

test.describe('anonymous pages in several tabs', () => {
	test('two tabs typing into one page at the same time keep every character', async ({
		context
	}) => {
		await mockAnonymous(context);
		const a = await context.newPage();
		await a.goto('/');
		await editorOf(a).click();
		await a.keyboard.type('seed ');
		await expect.poll(() => allText(a)).toContain('seed ');
		const b = await context.newPage();
		await b.goto('/');
		await expect(editorOf(b)).toHaveText('seed', { timeout: 20000 });
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await editorOf(b).click();
		await b.keyboard.press('Control+End');

		await Promise.all([
			a.keyboard.type('a'.repeat(30), { delay: 25 }),
			b.keyboard.type('b'.repeat(30), { delay: 25 })
		]);

		await expect
			.poll(
				async () => {
					const stored = (await allText(a))[0] ?? '';
					return [count(stored, 'a') - 0, count(stored, 'b')];
				},
				{ timeout: 15000 }
			)
			.toEqual([30, 30]);
		const stored = (await allText(a))[0]!;
		await expect.poll(() => shownText(a), { timeout: 15000 }).toBe(stored);
		await expect.poll(() => shownText(b), { timeout: 15000 }).toBe(stored);
		expect(stored.match(/seed/g)).toHaveLength(1);
	});

	test('a tab that missed every notice cannot revert another tab’s edit by an unrelated action', async ({
		context
	}) => {
		await mockAnonymous(context);
		const a = await context.newPage();
		await a.goto('/');
		await editorOf(a).click();
		await a.keyboard.type('page X base');
		await a.keyboard.press('Control+Shift+N');
		await a.keyboard.type('page Y');
		await expect.poll(async () => (await allText(a)).sort()).toEqual(['page X base', 'page Y']);
		const stale = await context.newPage();
		await dropBroadcastNotices(stale);
		await stale.goto('/');
		await expect(editorOf(stale)).not.toHaveText('', { timeout: 20000 });
		await openPages(a);
		await a.getByRole('button', { name: 'page X base', exact: true }).click();
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type(' EDITED-IN-A');
		await expect.poll(() => allText(a)).toContain('page X base EDITED-IN-A');

		// The stale tab only opens the page list and starts a new page.
		await openPages(stale);
		await stale.getByRole('button', { name: 'New page' }).click();
		await stale.waitForTimeout(800);

		expect(await allText(a)).toContain('page X base EDITED-IN-A');
	});

	test('a tab that missed every notice merges its typing into the page instead of replacing it', async ({
		context
	}) => {
		await mockAnonymous(context);
		const a = await context.newPage();
		await a.goto('/');
		await editorOf(a).click();
		await a.keyboard.type('base');
		await expect.poll(() => allText(a)).toContain('base');
		const stale = await context.newPage();
		await dropBroadcastNotices(stale);
		await stale.goto('/');
		await expect(editorOf(stale)).toHaveText('base', { timeout: 20000 });
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type(' +A');
		await expect.poll(() => allText(a)).toContain('base +A');

		await editorOf(stale).click();
		await stale.keyboard.press('Control+End');
		await stale.keyboard.type(' +B');

		await expect
			.poll(async () => {
				const [text = ''] = await allText(a);
				return text.includes('+A') && text.includes('+B') && text.match(/base/g)?.length === 1;
			})
			.toBe(true);
		// The tab that never heard from the other one catches up when it is shown again.
		await stale.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect.poll(() => shownText(stale)).toContain('+A');
	});

	test('the page that replaces a deleted one does not take the typing meant for it', async ({
		context
	}) => {
		await mockAnonymous(context);
		const a = await context.newPage();
		await a.goto('/');
		await editorOf(a).click();
		await a.keyboard.type('page X');
		await a.keyboard.press('Control+Shift+N');
		await a.keyboard.type('page Y');
		await expect.poll(async () => (await allText(a)).sort()).toEqual(['page X', 'page Y']);
		const b = await context.newPage();
		await b.goto('/');
		await expect(editorOf(b)).toHaveText('page Y', { timeout: 20000 });
		await openPages(b);
		await b.getByRole('button', { name: 'page X', exact: true }).click();
		await editorOf(b).click();
		await b.keyboard.press('Control+End');
		await b.keyboard.type(' +b1');

		await openPages(a);
		await a.getByRole('button', { name: 'Page menu for page X' }).click();
		await a.getByRole('button', { name: 'Delete', exact: true }).click();
		await a.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(b.locator('.page-row.active .page-title')).toHaveText('page Y', {
			timeout: 15000
		});
		await b.bringToFront();
		await b.keyboard.type(' +b2 +b3');
		await b.waitForTimeout(1000);

		expect(await shownText(b)).toBe('page Y');
		expect(await allText(a)).not.toContain('page Y +b2 +b3');
	});

	test('anonymous pages never reach the API and another browser context never sees them', async ({
		browser
	}) => {
		const requests: string[] = [];
		const first = await browser.newContext();
		const second = await browser.newContext();
		await mockAnonymous(first, requests);
		await mockAnonymous(second, requests);
		const a = await first.newPage();
		await a.goto('/');
		await editorOf(a).click();
		await a.keyboard.type('private anonymous note');
		await expect.poll(() => allText(a)).toContain('private anonymous note');
		const b = await second.newPage();
		await b.goto('/');
		await expect(editorOf(b)).toBeVisible({ timeout: 20000 });
		await b.waitForTimeout(1500);

		expect(await shownText(b)).toBe('');
		expect(await allText(b)).toEqual([]);
		expect(requests.filter((entry) => /\/pages|\/settings/.test(entry))).toEqual([]);
		await first.close();
		await second.close();
	});
});

test.describe('warnings that are true', () => {
	test('signed out, pages that reach no account say they are kept only in this browser', async ({
		context
	}) => {
		await mockAnonymous(context);
		const page = await context.newPage();
		await page.goto('/');
		const warning = page.getByRole('status').filter({ hasText: 'Not saved to an account' });
		await expect(editorOf(page)).toBeVisible({ timeout: 20000 });
		await page.waitForTimeout(1000);
		await expect(warning, 'nothing written yet, nothing to warn about').toHaveCount(0);

		await editorOf(page).click();
		await page.keyboard.type('a note nobody else has');
		await expect(warning).toContainText('kept only in this browser');
		await expect(warning).toContainText('private window');

		// Dismissing hides it for this tab; it comes back with the next one.
		await warning.getByRole('button', { name: 'Dismiss' }).click();
		await expect(warning).toHaveCount(0);
		await page.reload();
		await expect(editorOf(page)).toContainText('a note nobody else has', { timeout: 20000 });
		await expect(warning).toHaveCount(0);
		const another = await context.newPage();
		await another.goto('/');
		const again = another.getByRole('status').filter({ hasText: 'Not saved to an account' });
		await expect(again).toBeVisible({ timeout: 20000 });

		// Its sign-in button goes to sign-in.
		await again.getByRole('button', { name: 'Sign in' }).click();
		await expect(another.getByRole('dialog', { name: 'Login' })).toBeVisible();
	});

	test('signed in, the pages are in an account and the warning is not shown', async ({
		context
	}) => {
		const server = new FakeServer();
		server.signIn(accountA).addPage(PAGE, 'in an account');
		await server.attach(context);
		const page = await context.newPage();
		await storeLocalPages(page, accountA, [
			{ id: PAGE, content: 'in an account', updatedAt: EARLY }
		]);
		await page.goto('/');
		await expect(editorOf(page)).toContainText('in an account', { timeout: 30000 });
		await page.waitForTimeout(1500);
		await expect(
			page.getByRole('status').filter({ hasText: 'Not saved to an account' })
		).toHaveCount(0);
	});
});

test.describe('other tabs’ cursors', () => {
	test('while the live room is joined, another tab of the account is still shown, once, as its own tab', async ({
		context
	}) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'alpha beta gamma');
		await server.attach(context, { room: { account: accountA, pageId: PAGE } });
		const a = await context.newPage();
		await storeLocalPages(a, accountA, [
			{ id: PAGE, content: 'alpha beta gamma', updatedAt: EARLY }
		]);
		await a.goto('/');
		const b = await context.newPage();
		await b.goto('/');
		await expect(editorOf(a)).toContainText('alpha', { timeout: 30000 });
		await expect(editorOf(b)).toContainText('alpha', { timeout: 30000 });
		await expect.poll(() => data.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
		// Both tabs are in the room, which lists each as the account and not as a tab.
		await expect.poll(() => server.room!.connections.length, { timeout: 30000 }).toBe(2);

		await editorOf(a).click();
		await a.keyboard.press('Control+Home');
		await a.keyboard.press('ArrowRight');
		await a.keyboard.press('ArrowRight');

		const carets = b.locator('[data-remote-cursor]');
		await expect(carets).toHaveCount(1, { timeout: 15000 });
		await expect(carets.first()).toHaveAttribute('data-remote-cursor', /^Tab /);
		await expect(b.locator(`[data-remote-cursor="${accountA.displayName}"]`)).toHaveCount(0);
		// It follows the caret as it moves, and does not multiply.
		await a.keyboard.press('End');
		await a.waitForTimeout(800);
		await expect(carets).toHaveCount(1);
	});
});

test.describe('older versions of the app', () => {
	test('a tab restores what an older tab overwrote, and says so', async ({ context }) => {
		await mockAnonymous(context);
		const page = await context.newPage();
		await page.goto('/');
		await editorOf(page).click();
		await page.keyboard.type('what this tab typed');
		await expect.poll(() => allText(page)).toContain('what this tab typed');
		const stored = (await readStored(page))[0]!;
		expect(stored.crdt).toBe(true);

		// An older tab writes the page back as plain text, as the previous version does: no
		// document, no format stamp, and the text it last knew.
		const older = await context.newPage();
		await older.goto('/robots.txt');
		await older.evaluate(
			({ id }) =>
				new Promise<void>((resolve, reject) => {
					const open = indexedDB.open('blank');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction('pages', 'readwrite');
						const store = tx.objectStore('pages');
						const read = store.get(['anonymous', id]);
						read.onsuccess = () => {
							const record = read.result;
							delete record.crdt;
							delete record.format;
							record.content = 'what an older tab last knew';
							record.title = record.content;
							store.put(record);
						};
						tx.oncomplete = () => {
							db.close();
							new BroadcastChannel('pages').postMessage({
								type: 'page-updated',
								id,
								userId: 'anonymous'
							});
							resolve();
						};
						tx.onerror = () => reject(tx.error);
					};
				}),
			{ id: stored.id }
		);

		// The document comes back, and what the older tab wrote that this tab never had is kept as
		// a copy, not dropped.
		await expect
			.poll(async () => (await readStored(page)).map((entry) => entry.content).sort(), {
				timeout: 20000
			})
			.toEqual(['what an older tab last knew', 'what this tab typed']);
		const restored = (await readStored(page)).find(
			(entry) => entry.content === 'what this tab typed'
		);
		expect(restored?.crdt).toBe(true);
		await expect(editorOf(page)).toContainText('what this tab typed');
		await expect(
			page.getByRole('alert').filter({ hasText: 'older version of Blank' })
		).toBeVisible();
	});

	test('an older tab typing one character at a time leaves one copy of what it wrote, not one per keystroke', async ({
		context
	}) => {
		await mockAnonymous(context);
		const page = await context.newPage();
		await page.goto('/');
		await editorOf(page).click();
		await page.keyboard.type('the document');
		await expect.poll(() => allText(page)).toContain('the document');
		const stored = (await readStored(page))[0]!;

		const older = await context.newPage();
		await older.goto('/robots.txt');
		// Each keystroke of the older tab saves the whole page as plain text and tells the others.
		for (const text of ['older t', 'older ty', 'older typ', 'older typi', 'older typing']) {
			await older.evaluate(
				({ id, text }) =>
					new Promise<void>((resolve, reject) => {
						const open = indexedDB.open('blank');
						open.onerror = () => reject(open.error);
						open.onsuccess = () => {
							const db = open.result;
							const tx = db.transaction('pages', 'readwrite');
							const store = tx.objectStore('pages');
							const read = store.get(['anonymous', id]);
							read.onsuccess = () => {
								const record = read.result;
								delete record.crdt;
								delete record.format;
								record.content = text;
								record.title = text;
								store.put(record);
							};
							tx.oncomplete = () => {
								db.close();
								new BroadcastChannel('pages').postMessage({
									type: 'page-updated',
									id,
									userId: 'anonymous'
								});
								resolve();
							};
							tx.onerror = () => reject(tx.error);
						};
					}),
				{ id: stored.id, text }
			);
			await older.waitForTimeout(150);
		}

		await expect
			.poll(async () => (await readStored(page)).map((entry) => entry.content).sort(), {
				timeout: 20000
			})
			.toEqual(['older typing', 'the document']);
		await page.waitForTimeout(2500);
		expect((await readStored(page)).map((entry) => entry.content).sort()).toEqual([
			'older typing',
			'the document'
		]);
		await expect(editorOf(page)).toContainText('the document');
	});

	test('an older tab writing back text this tab already had adds nothing and loses nothing', async ({
		context
	}) => {
		await mockAnonymous(context);
		const page = await context.newPage();
		await page.goto('/');
		await editorOf(page).click();
		await page.keyboard.type('first');
		await expect.poll(() => allText(page)).toContain('first');
		await page.keyboard.type(' second');
		await expect.poll(() => allText(page)).toContain('first second');
		const stored = (await readStored(page))[0]!;

		// A stale older tab writes the page back as it last knew it: an earlier text of this page.
		const older = await context.newPage();
		await older.goto('/robots.txt');
		await older.evaluate(
			({ id }) =>
				new Promise<void>((resolve, reject) => {
					const open = indexedDB.open('blank');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction('pages', 'readwrite');
						const store = tx.objectStore('pages');
						const read = store.get(['anonymous', id]);
						read.onsuccess = () => {
							const record = read.result;
							delete record.crdt;
							delete record.format;
							record.content = 'first';
							record.title = 'first';
							store.put(record);
						};
						tx.oncomplete = () => {
							db.close();
							new BroadcastChannel('pages').postMessage({
								type: 'page-updated',
								id,
								userId: 'anonymous'
							});
							resolve();
						};
						tx.onerror = () => reject(tx.error);
					};
				}),
			{ id: stored.id }
		);

		await expect
			.poll(async () => (await readStored(page)).map((entry) => entry.content), { timeout: 20000 })
			.toEqual(['first second']);
		await page.waitForTimeout(1000);
		expect((await readStored(page)).map((entry) => entry.content)).toEqual(['first second']);
	});
});

test.describe('older versions of the app, removing pages', () => {
	test('a page an older tab removed from storage is written back by the tab that holds it', async ({
		context
	}) => {
		await mockAnonymous(context);
		const page = await context.newPage();
		await page.goto('/');
		await editorOf(page).click();
		await page.keyboard.type('a page made by this version');
		await expect.poll(() => allText(page)).toContain('a page made by this version');
		const stored = (await readStored(page))[0]!;

		// The previous version's sync replaces a page it cannot upload with a copy and removes the
		// original record. Here: the record is gone and the other tabs are told.
		const older = await context.newPage();
		await older.goto('/robots.txt');
		await older.evaluate(
			({ id }) =>
				new Promise<void>((resolve, reject) => {
					const open = indexedDB.open('blank');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction('pages', 'readwrite');
						tx.objectStore('pages').delete(['anonymous', id]);
						tx.oncomplete = () => {
							db.close();
							new BroadcastChannel('pages').postMessage({
								type: 'deleted-page',
								id,
								userId: 'anonymous'
							});
							resolve();
						};
						tx.onerror = () => reject(tx.error);
					};
				}),
			{ id: stored.id }
		);

		await expect
			.poll(async () => (await readStored(page)).map((entry) => entry.content), { timeout: 20000 })
			.toContain('a page made by this version');
		await expect(editorOf(page)).toContainText('a page made by this version');
		await expect(
			page.getByRole('alert').filter({ hasText: 'older version of Blank' })
		).toBeVisible();
	});
});

test.describe('one account in several tabs', () => {
	test('a stale tab cannot destroy another tab’s unsent offline edit', async ({ context }) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(OTHER, 'other');
		data.addPage(PAGE, 'doc');
		await server.attach(context);
		const a = await context.newPage();
		await dropBroadcastNotices(a);
		await storeLocalPages(
			a,
			accountA,
			[
				{ id: OTHER, content: 'other', updatedAt: LATE },
				{ id: PAGE, content: 'doc', updatedAt: EARLY }
			],
			{ activePageId: OTHER }
		);
		await a.goto('/');
		const b = await context.newPage();
		await b.goto('/');
		await expect(editorOf(a)).toContainText('other', { timeout: 30000 });
		await expect(editorOf(b)).toContainText('other', { timeout: 30000 });
		await expect.poll(() => data.rows.get(OTHER)!.crdt_enabled, { timeout: 30000 }).toBe(true);

		// Tab B opens the page, seeds it, then loses the network and types.
		await openPages(b);
		await b.getByRole('button', { name: 'doc', exact: true }).click();
		await triggerSync(b);
		await expect.poll(() => data.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
		server.pagesBlocked = true;
		await editorOf(b).click();
		await b.keyboard.press('Control+End');
		await b.keyboard.type(' +B-UNSENT');
		await expect.poll(() => allText(b)).toContain('doc +B-UNSENT');

		// Tab A never heard of any of it, opens the same page and types too.
		await openPages(a);
		await a.getByRole('button', { name: 'doc', exact: true }).click();
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type(' +A');
		await a.waitForTimeout(1500);

		const everywhere = (await allText(b)).join('\n');
		expect(everywhere).toContain('+B-UNSENT');
		expect(everywhere).toContain('+A');

		server.pagesBlocked = false;
		await triggerSync(b);
		await triggerSync(a);
		await expect
			.poll(
				() =>
					[...data.rows.values()]
						.map((row) => (data.docs.has(row.id) ? data.text(row.id) : row.content))
						.join('\n'),
				{ timeout: 30000 }
			)
			.toContain('+B-UNSENT');
		expect(
			[...data.rows.values()].map((row) => data.text(row.id) || row.content).join('\n')
		).toContain('+A');
	});

	test('signing out saves unsynced work to the account first', async ({ context }) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'seed');
		await server.attach(context);
		const page = await context.newPage();
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'seed', updatedAt: EARLY }]);
		await page.goto('/');
		await expect(editorOf(page)).toContainText('seed', { timeout: 30000 });
		await expect.poll(() => data.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
		await page.waitForTimeout(1500);
		await editorOf(page).click();
		await page.keyboard.press('Control+Shift+N');
		await page.keyboard.type('a note typed just before signing out');

		await openSettings(page);
		await page.getByRole('button', { name: 'Logout' }).click();

		await expect.poll(() => server.logoutCalls, { timeout: 30000 }).toEqual([accountA.sessionId]);
		const saved = [...data.rows.values()].map((row) => data.text(row.id) || row.content);
		expect(saved.join('\n')).toContain('a note typed just before signing out');
		expect((await readStored(page)).filter((entry) => entry.userId === accountA.userId)).toEqual(
			[]
		);
		await expect(page.getByRole('dialog')).toHaveCount(0);
	});

	for (const { ending, notice } of [
		{
			ending: 'the server ends the session',
			notice: { type: 'auth-session-updated', userId: null, sessionId: null }
		},
		{
			// The sign-in relay is shared by every app; signing out elsewhere deletes nothing of Blank's.
			ending: 'another app signs the account out',
			notice: {
				type: 'auth-session-removed',
				userId: accountA.userId,
				sessionId: accountA.sessionId
			}
		}
	]) {
		test(`typing that waits behind a slow device write is still stored after ${ending}`, async ({
			context
		}) => {
			const server = new FakeServer();
			const data = server.signIn(accountA);
			data.addPage(PAGE, 'seed');
			await server.attach(context);
			const page = await context.newPage();
			await storeLocalPages(page, accountA, [{ id: PAGE, content: 'seed', updatedAt: EARLY }]);
			await page.goto('/');
			await expect(editorOf(page)).toContainText('seed', { timeout: 30000 });
			await expect.poll(() => data.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
			await page.waitForTimeout(1500);

			// Another connection keeps a write open on the pages store, so this tab's next write waits
			// for it and the writes after that wait in the tab's queue.
			await page.evaluate(
				() =>
					new Promise<void>((resolve, reject) => {
						const flags = window as unknown as { releaseHold?: boolean };
						flags.releaseHold = false;
						const open = indexedDB.open('blank');
						open.onerror = () => reject(open.error);
						open.onsuccess = () => {
							const db = open.result;
							const tx = db.transaction(['pages', 'settings'], 'readwrite');
							const store = tx.objectStore('pages');
							const spin = () => {
								if (!flags.releaseHold) store.count().onsuccess = spin;
							};
							tx.oncomplete = () => db.close();
							spin();
							resolve();
						};
					})
			);
			await editorOf(page).click();
			await page.keyboard.press('Control+End');
			await page.keyboard.type(' typed-while-writing');
			await expect(editorOf(page)).toContainText('seed typed-while-writing');

			// The server no longer knows the session. The notice comes from elsewhere, and this tab asks
			// the server, which confirms it. Nothing deleted the account's pages from this device.
			server.signedIn = [];
			server.activeSessionId = null;
			await page.evaluate((message) => {
				const channel = new BroadcastChannel('auth');
				channel.postMessage({ ...message, sourceTabId: 'another-tab' });
				channel.close();
			}, notice);
			await expect
				.poll(() => page.evaluate(() => localStorage.getItem('blank-last-auth-session') ?? ''), {
					timeout: 15000
				})
				.not.toContain(accountA.userId);
			await page.evaluate(() => {
				(window as unknown as { releaseHold?: boolean }).releaseHold = true;
			});

			await expect
				.poll(
					async () =>
						(await readStored(page)).find(
							(entry) => entry.userId === accountA.userId && entry.id === PAGE
						)?.content,
					{ timeout: 15000 }
				)
				.toBe('seed typed-while-writing');
		});
	}

	test('signing out offline with unsynced work asks first, and Cancel keeps everything', async ({
		context
	}) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'seed');
		await server.attach(context);
		const page = await context.newPage();
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'seed', updatedAt: EARLY }]);
		await page.goto('/');
		await expect(editorOf(page)).toContainText('seed', { timeout: 30000 });
		await expect.poll(() => data.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
		await page.waitForTimeout(1500);
		server.pagesBlocked = true;
		await editorOf(page).click();
		await page.keyboard.press('Control+End');
		await page.keyboard.type(' UNSYNCED-WORK');
		await expect.poll(() => allText(page)).toContain('seed UNSYNCED-WORK');
		await context.setOffline(true);

		await openSettings(page);
		await page.getByRole('button', { name: 'Logout' }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText("You're offline");
		await expect(dialog).toContainText('will be lost');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);
		expect(server.logoutCalls).toEqual([]);
		expect(await allText(page)).toContain('seed UNSYNCED-WORK');

		// Signing out anyway removes the account here at once and ends the session later.
		await openSettings(page);
		await page.getByRole('button', { name: 'Logout' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Sign out anyway' }).click();
		await expect
			.poll(async () =>
				(await readStored(page)).filter((entry) => entry.userId === accountA.userId)
			)
			.toEqual([]);
		expect(server.logoutCalls).toEqual([]);
		await context.setOffline(false);
		server.pagesBlocked = false;
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await expect.poll(() => server.logoutCalls, { timeout: 30000 }).toEqual([accountA.sessionId]);
	});
});

test.describe('several accounts on one device', () => {
	test('switching accounts offline asks nothing and the server is told when the connection returns', async ({
		context
	}) => {
		const server = new FakeServer();
		server.signIn(accountA);
		server.signIn(accountB, { active: false });
		await server.attach(context);
		const page = await context.newPage();
		const known = [accountA, accountB];
		await storeLocalPages(page, accountB, [{ id: OTHER, content: 'B page', updatedAt: EARLY }], {
			active: false,
			knownAccounts: known
		});
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'A page', updatedAt: EARLY }], {
			knownAccounts: known
		});
		await page.goto('/');
		await expect(editorOf(page)).toContainText('A page', { timeout: 30000 });
		await context.setOffline(true);

		await openSettings(page);
		await page.getByRole('button', { name: 'Switch Account' }).click();
		await page
			.getByRole('dialog', { name: 'Accounts' })
			.getByRole('button', { name: new RegExp(`^${accountB.displayName}`) })
			.click();

		await expect(editorOf(page)).toContainText('B page', { timeout: 15000 });
		await expect(page.getByRole('dialog', { name: /sign out/i })).toHaveCount(0);
		expect(server.switchCalls).toEqual([]);

		await context.setOffline(false);
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await expect.poll(() => server.switchCalls, { timeout: 30000 }).toEqual([accountB.sessionId]);
		expect(server.activeSessionId).toBe(accountB.sessionId);
	});

	test('the first sync of an account being switched to acts as that account', async ({
		context
	}) => {
		const server = new FakeServer();
		server.signIn(accountA);
		const dataB = server.signIn(accountB, { active: false });
		dataB.addPage(OTHER, 'B page from the server');
		await server.attach(context);
		const page = await context.newPage();
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'A page', updatedAt: EARLY }], {
			knownAccounts: [accountA, accountB]
		});
		await page.goto('/');
		await expect(editorOf(page)).toContainText('A page', { timeout: 30000 });
		await page.waitForTimeout(1500);
		const before = server.dataRequests.length;

		await openSettings(page);
		await page.getByRole('button', { name: 'Switch Account' }).click();
		await page
			.getByRole('dialog', { name: 'Accounts' })
			.getByRole('button', { name: new RegExp(`^${accountB.displayName}`) })
			.click();

		await expect(editorOf(page)).toContainText('B page from the server', { timeout: 30000 });
		const afterSwitch = server.dataRequests
			.slice(before)
			.filter((entry) => entry.path === '/pages/sync');
		expect(afterSwitch.length).toBeGreaterThan(0);
		expect(afterSwitch.some((entry) => entry.sessionId === accountB.sessionId)).toBe(true);
		// Nothing asked for account B's pages as account A, which the page on screen still was.
		const switchedAt = afterSwitch.findIndex((entry) => entry.sessionId === accountB.sessionId);
		expect(
			afterSwitch.slice(switchedAt).every((entry) => entry.sessionId === accountB.sessionId)
		).toBe(true);
	});

	test('a tab that never typed in a page makes no copy of it when another tab adopts the server document', async ({
		context
	}) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'hello');
		await server.attach(context);
		const a = await context.newPage();
		await storeLocalPages(a, accountA, [{ id: PAGE, content: 'hello', updatedAt: EARLY }]);
		// Nothing reaches the server until tab A syncs on purpose.
		server.pagesBlocked = true;
		await a.goto('/');
		await expect(editorOf(a)).toContainText('hello', { timeout: 30000 });
		const b = await context.newPage();
		// Tab B can be made to miss other tabs' notices for a while, as a tab in the background can.
		await b.addInitScript(() => {
			const flags = window as unknown as { dropNotices?: boolean };
			const property = Object.getOwnPropertyDescriptor(BroadcastChannel.prototype, 'onmessage')!;
			Object.defineProperty(BroadcastChannel.prototype, 'onmessage', {
				configurable: true,
				get() {
					return property.get!.call(this);
				},
				set(handler: ((event: MessageEvent) => void) | null) {
					property.set!.call(
						this,
						handler &&
							((event: MessageEvent) => {
								if (!flags.dropNotices) handler.call(this, event);
							})
					);
				}
			});
		});
		await b.goto('/');
		await expect(editorOf(b)).toContainText('hello', { timeout: 30000 });

		// Only tab A types; tab B takes the stored page in.
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type('X');
		await expect(editorOf(b)).toContainText('helloX', { timeout: 15000 });
		const bootstrap = (await readStored(a)).find((entry) => entry.id === PAGE)!.lineage;
		expect(bootstrap).not.toBeNull();

		// Tab A's sync replaces the page's document with the server's, and A keeps typing on it.
		await b.evaluate(() => {
			(window as unknown as { dropNotices?: boolean }).dropNotices = true;
		});
		server.pagesBlocked = false;
		await triggerSync(a);
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.lineage, {
				timeout: 30000
			})
			.not.toBe(bootstrap);
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type('Y');
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloXY');

		// Tab B catches up with the stored page.
		await b.evaluate(() => {
			(window as unknown as { dropNotices?: boolean }).dropNotices = false;
			window.dispatchEvent(new Event('focus'));
		});
		await expect(editorOf(b)).toContainText('helloXY', { timeout: 15000 });
		await editorOf(b).click();
		await b.keyboard.press('Control+End');
		await b.keyboard.type('Z');

		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloXYZ');
		const pages = (await readStored(a)).filter((entry) => entry.deletedAt === null);
		expect(pages.filter((entry) => entry.title.includes('Local conflict'))).toEqual([]);
	});

	test('a tab whose sync adopts the server document while it reads the stored pages stays on that document', async ({
		context
	}) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'hello');
		await server.attach(context);
		const a = await context.newPage();
		await storeLocalPages(a, accountA, [{ id: PAGE, content: 'hello', updatedAt: EARLY }]);
		server.pagesBlocked = true;
		await a.goto('/');
		await expect(editorOf(a)).toContainText('hello', { timeout: 30000 });
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type('X');
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloX');
		const bootstrap = (await readStored(a)).find((entry) => entry.id === PAGE)!.lineage;
		expect(bootstrap).not.toBeNull();

		// Another connection keeps a write open, so the tab's read of its stored pages waits.
		await a.evaluate(
			() =>
				new Promise<void>((resolve, reject) => {
					const flags = window as unknown as { releaseHold?: boolean };
					flags.releaseHold = false;
					const open = indexedDB.open('blank');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction(['pages', 'settings'], 'readwrite');
						const store = tx.objectStore('pages');
						const spin = () => {
							if (!flags.releaseHold) store.count().onsuccess = spin;
						};
						tx.oncomplete = () => db.close();
						spin();
						resolve();
					};
				})
		);
		await a.evaluate(() => window.dispatchEvent(new Event('focus')));
		await a.waitForTimeout(300);

		// The sync finishes while that read is in flight and adopts the server's document.
		server.pagesBlocked = false;
		await triggerSync(a);
		await expect.poll(() => data.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
		await expect.poll(() => data.text(PAGE), { timeout: 30000 }).toBe('helloX');
		await a.waitForTimeout(300);
		await a.evaluate(() => {
			(window as unknown as { releaseHold?: boolean }).releaseHold = true;
		});
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.lineage, {
				timeout: 15000
			})
			.not.toBe(bootstrap);

		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type('YZ');
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloXYZ');
		await a.waitForTimeout(1000);
		const pages = (await readStored(a)).filter((entry) => entry.deletedAt === null);
		expect(pages.filter((entry) => entry.title.includes('Local conflict'))).toEqual([]);
		expect(pages.find((entry) => entry.id === PAGE)!.lineage).not.toBe(bootstrap);
	});

	test('a slow read of every stored page does not pull a tab back to a base a sibling replaced', async ({
		context
	}) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'hello');
		await server.attach(context);
		const a = await context.newPage();
		await storeLocalPages(a, accountA, [{ id: PAGE, content: 'hello', updatedAt: EARLY }]);
		server.pagesBlocked = true;
		await a.goto('/');
		await expect(editorOf(a)).toContainText('hello', { timeout: 30000 });
		const b = await context.newPage();
		// Tab B's reads of every stored page can be made to finish late, after what they read.
		await b.addInitScript(() => {
			const flags = window as unknown as { slowFullRead?: boolean; releaseRead?: boolean };
			const transaction = IDBDatabase.prototype.transaction;
			IDBDatabase.prototype.transaction = function (
				this: IDBDatabase,
				stores: string | string[],
				mode?: IDBTransactionMode,
				options?: IDBTransactionOptions
			) {
				const tx = transaction.call(this, stores, mode, options);
				if (
					flags.slowFullRead &&
					Array.isArray(stores) &&
					stores.length === 2 &&
					(mode ?? 'readonly') === 'readonly'
				) {
					let handler: ((event: Event) => void) | null = null;
					const done = (event: Event) => {
						if (flags.releaseRead) handler?.call(tx, event);
						else setTimeout(() => done(event), 50);
					};
					Object.defineProperty(tx, 'oncomplete', {
						configurable: true,
						get: () => handler,
						set: (value) => {
							handler = value;
						}
					});
					tx.addEventListener('complete', done);
				}
				return tx;
			} as typeof transaction;
		});
		await b.goto('/');
		await expect(editorOf(b)).toContainText('hello', { timeout: 30000 });

		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type('X');
		await expect(editorOf(b)).toContainText('helloX', { timeout: 15000 });
		const bootstrap = (await readStored(a)).find((entry) => entry.id === PAGE)!.lineage;
		expect(bootstrap).not.toBeNull();

		// Tab B starts reading every stored page; the read sees the old base and finishes late.
		await b.evaluate(() => {
			(window as unknown as { slowFullRead?: boolean }).slowFullRead = true;
			window.dispatchEvent(new Event('focus'));
		});
		await b.waitForTimeout(300);

		// Meanwhile tab A's sync adopts the server document, and tab B takes it in from storage.
		server.pagesBlocked = false;
		await triggerSync(a);
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.lineage, {
				timeout: 30000
			})
			.not.toBe(bootstrap);
		await b.waitForTimeout(1000);
		await b.evaluate(() => {
			const flags = window as unknown as { slowFullRead?: boolean; releaseRead?: boolean };
			flags.slowFullRead = false;
			flags.releaseRead = true;
		});
		await b.waitForTimeout(1000);

		await editorOf(b).click();
		await b.keyboard.press('Control+End');
		await b.keyboard.type('Z');
		await expect
			.poll(async () => (await readStored(b)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloXZ');
		await b.waitForTimeout(1000);
		const pages = (await readStored(b)).filter((entry) => entry.deletedAt === null);
		expect(pages.filter((entry) => entry.title.includes('Local conflict'))).toEqual([]);
		expect(pages.find((entry) => entry.id === PAGE)!.lineage).not.toBe(bootstrap);
	});

	test('typing while a tab reads its stored pages back does not start the read over', async ({
		context
	}) => {
		const server = new FakeServer();
		const data = server.signIn(accountA);
		data.addPage(PAGE, 'hello');
		await server.attach(context);
		const a = await context.newPage();
		await storeLocalPages(a, accountA, [{ id: PAGE, content: 'hello', updatedAt: EARLY }]);
		server.pagesBlocked = true;
		// Counts reads of every stored page, which read the pages and settings stores together.
		await a.addInitScript(() => {
			const counter = window as unknown as { storedReads: number };
			counter.storedReads = 0;
			const transaction = IDBDatabase.prototype.transaction;
			IDBDatabase.prototype.transaction = function (
				this: IDBDatabase,
				stores: string | string[],
				mode?: IDBTransactionMode,
				options?: IDBTransactionOptions
			) {
				if (Array.isArray(stores) && stores.length === 2 && (mode ?? 'readonly') === 'readonly')
					counter.storedReads += 1;
				return transaction.call(this, stores, mode, options);
			} as typeof transaction;
		});
		await a.goto('/');
		await expect(editorOf(a)).toContainText('hello', { timeout: 30000 });
		await editorOf(a).click();
		await a.keyboard.press('Control+End');
		await a.keyboard.type('X');
		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloX');
		await a.waitForTimeout(500);

		await a.evaluate(
			() =>
				new Promise<void>((resolve, reject) => {
					const flags = window as unknown as { releaseHold?: boolean };
					flags.releaseHold = false;
					const open = indexedDB.open('blank');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction(['pages', 'settings'], 'readwrite');
						const store = tx.objectStore('pages');
						const spin = () => {
							if (!flags.releaseHold) store.count().onsuccess = spin;
						};
						tx.oncomplete = () => db.close();
						spin();
						resolve();
					};
				})
		);
		const before = await a.evaluate(
			() => (window as unknown as { storedReads: number }).storedReads
		);
		await a.evaluate(() => window.dispatchEvent(new Event('focus')));
		await a.waitForTimeout(300);
		await a.keyboard.type('YZ', { delay: 100 });
		await a.evaluate(() => {
			(window as unknown as { releaseHold?: boolean }).releaseHold = true;
		});

		await expect
			.poll(async () => (await readStored(a)).find((entry) => entry.id === PAGE)?.content)
			.toBe('helloXYZ');
		await a.waitForTimeout(1000);
		const reads = await a.evaluate(
			() => (window as unknown as { storedReads: number }).storedReads
		);
		expect(reads - before).toBe(1);
	});

	test('a background sync of another account and a sync of the account on screen both run, one after the other', async ({
		context
	}) => {
		const server = new FakeServer();
		const dataA = server.signIn(accountA);
		const dataB = server.signIn(accountB, { active: false });
		dataA.addPage(PAGE, 'A page');
		dataB.addPage(OTHER, 'B page');
		await server.attach(context);
		const page = await context.newPage();
		const known = [accountA, accountB];
		await storeLocalPages(
			page,
			accountB,
			[{ id: OTHER, content: 'B page kept-offline', updatedAt: LATE, syncStatus: 'dirty' }],
			{ active: false, knownAccounts: known }
		);
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'A page', updatedAt: EARLY }], {
			knownAccounts: known
		});
		// Nothing reaches the server while the page loads, so account B is still unsaved after it.
		server.pagesBlocked = true;
		await page.goto('/');
		await expect(editorOf(page)).toContainText('A page', { timeout: 30000 });
		const warning = page.getByRole('alert').filter({ hasText: accountB.displayName });
		await expect(warning).toContainText('the server cannot be reached', { timeout: 15000 });

		// Account B's pass is still waiting for the server when the account on screen syncs.
		server.pagesBlocked = false;
		server.slowSessions.set(accountB.sessionId, 2500);
		const before = server.dataRequests.length;
		await warning.getByRole('button', { name: 'Try now' }).click();
		await expect
			.poll(() =>
				server.dataRequests.slice(before).some((entry) => entry.sessionId === accountB.sessionId)
			)
			.toBe(true);
		await openSettings(page);
		await page.evaluate(() => {
			const seen: string[] = [];
			(window as unknown as { seen: string[] }).seen = seen;
			const look = () => {
				const text = 'Sync already in progress';
				if (document.body.innerText.includes(text) && !seen.includes(text)) seen.push(text);
			};
			new MutationObserver(look).observe(document.body, {
				subtree: true,
				childList: true,
				characterData: true
			});
		});
		const triggeredAt = server.dataRequests.length;
		await triggerSync(page);

		await expect
			.poll(() => dataB.text(OTHER) || dataB.rows.get(OTHER)!.content, { timeout: 15000 })
			.toContain('kept-offline');
		await expect
			.poll(
				() =>
					server.dataRequests
						.slice(triggeredAt)
						.some(
							(entry) => entry.sessionId === accountA.sessionId && entry.path === '/pages/sync'
						),
				{ timeout: 15000 }
			)
			.toBe(true);
		await page.waitForTimeout(1000);
		expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
		// Account B's pass ran rather than being reported as unable to reach the server.
		await expect(warning).toHaveCount(0, { timeout: 10000 });
		// Its result is stored on the device: account B is still signed in.
		await expect
			.poll(
				async () =>
					(await readStored(page)).find((entry) => entry.id === OTHER)?.syncStatus ?? 'missing'
			)
			.toBe('synced');
	});

	test('a background sync of an account another tab signs out does not write its pages back', async ({
		context
	}) => {
		const server = new FakeServer();
		const dataA = server.signIn(accountA);
		const dataB = server.signIn(accountB, { active: false });
		dataA.addPage(PAGE, 'A page');
		dataB.addPage(OTHER, 'B page');
		await server.attach(context);
		const page = await context.newPage();
		const known = [accountA, accountB];
		await storeLocalPages(
			page,
			accountB,
			[{ id: OTHER, content: 'B page kept-offline', updatedAt: LATE, syncStatus: 'dirty' }],
			{ active: false, knownAccounts: known }
		);
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'A page', updatedAt: EARLY }], {
			knownAccounts: known
		});
		server.pagesBlocked = true;
		await page.goto('/');
		await expect(editorOf(page)).toContainText('A page', { timeout: 30000 });
		const warning = page.getByRole('alert').filter({ hasText: accountB.displayName });
		await expect(warning).toContainText('the server cannot be reached', { timeout: 15000 });

		// Account B's pass has read B's pages and is waiting for the server.
		server.pagesBlocked = false;
		server.slowSessions.set(accountB.sessionId, 1500);
		const before = server.dataRequests.length;
		await warning.getByRole('button', { name: 'Try now' }).click();
		await expect
			.poll(() =>
				server.dataRequests.slice(before).some((entry) => entry.sessionId === accountB.sessionId)
			)
			.toBe(true);

		// Meanwhile another Blank tab signs account B out and deletes its pages from the device.
		await page.evaluate(
			(userId) =>
				new Promise<void>((resolve, reject) => {
					const channel = new BroadcastChannel('pages');
					channel.postMessage({ type: 'account-data-deleted', userId });
					channel.close();
					const open = indexedDB.open('blank');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction('pages', 'readwrite');
						const cursor = tx.objectStore('pages').openCursor();
						cursor.onsuccess = () => {
							const entry = cursor.result;
							if (!entry) return;
							if ((entry.value as { userId: string }).userId === userId) entry.delete();
							entry.continue();
						};
						tx.oncomplete = () => {
							db.close();
							resolve();
						};
						tx.onerror = () => reject(tx.error);
					};
				}),
			accountB.userId
		);
		expect((await readStored(page)).filter((entry) => entry.userId === accountB.userId)).toEqual(
			[]
		);

		// The pass finishes after the deletion, and writes nothing of account B back.
		await expect
			.poll(() => dataB.text(OTHER) || dataB.rows.get(OTHER)!.content, { timeout: 15000 })
			.toContain('kept-offline');
		await expect(warning).toHaveCount(0, { timeout: 30000 });
		await page.waitForTimeout(1000);
		expect((await readStored(page)).filter((entry) => entry.userId === accountB.userId)).toEqual(
			[]
		);
	});

	test('an account that is no longer on screen keeps syncing, and says so while it cannot', async ({
		context
	}) => {
		const server = new FakeServer();
		const dataA = server.signIn(accountA);
		server.signIn(accountB, { active: false });
		dataA.addPage(PAGE, 'A page');
		await server.attach(context);
		const page = await context.newPage();
		const known = [accountA, accountB];
		await storeLocalPages(page, accountB, [{ id: OTHER, content: 'B page', updatedAt: EARLY }], {
			active: false,
			knownAccounts: known
		});
		await storeLocalPages(page, accountA, [{ id: PAGE, content: 'A page', updatedAt: EARLY }], {
			knownAccounts: known
		});
		await page.goto('/');
		await expect(editorOf(page)).toContainText('A page', { timeout: 30000 });
		await expect.poll(() => dataA.rows.get(PAGE)!.crdt_enabled, { timeout: 30000 }).toBe(true);
		await page.waitForTimeout(1500);

		// Account A has changes that never reach the server, then the person moves to account B.
		server.pagesBlocked = true;
		await editorOf(page).click();
		await page.keyboard.press('Control+End');
		await page.keyboard.type(' unsent-edit');
		await expect.poll(() => allText(page)).toContain('A page unsent-edit');
		await context.setOffline(true);
		await openSettings(page);
		await page.getByRole('button', { name: 'Switch Account' }).click();
		await page
			.getByRole('dialog', { name: 'Accounts' })
			.getByRole('button', { name: new RegExp(`^${accountB.displayName}`) })
			.click();
		await expect(editorOf(page)).toContainText('B page', { timeout: 15000 });

		const warning = page.getByRole('alert').filter({ hasText: accountA.displayName });
		await expect(warning).toContainText('not saved to that account yet', { timeout: 15000 });
		await expect(warning).toContainText("you're offline");

		// Back online: account A is synced as itself, though account B is the one on screen.
		await context.setOffline(false);
		server.pagesBlocked = false;
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await expect
			.poll(() => dataA.text(PAGE) || dataA.rows.get(PAGE)!.content, { timeout: 45000 })
			.toContain('unsent-edit');
		expect(
			server.dataRequests.some(
				(entry) => entry.sessionId === accountA.sessionId && entry.method === 'POST'
			)
		).toBe(true);
		await expect(warning).toHaveCount(0, { timeout: 15000 });
		void summary;
	});
});
