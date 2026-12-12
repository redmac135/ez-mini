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
