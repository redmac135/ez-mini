import { expect, test, type BrowserContext, type Page } from 'playwright/test';
import {
	FakeServer,
	accountA,
	accountB,
	rememberSignIn,
	seedDevicePage
} from './support/fake-server';
import {
	dropBroadcastNotices,
	editorOf,
	openPages,
	openSettings,
	readStored
} from './support/helpers';

// Pages are CRDT documents kept in IndexedDB. Tabs of one browser share it and merge each
// other's typing live, showing each other's carets; IndexedDB syncs with the server for every
// signed-in account; and people a page is shared with edit it live together.

async function signedOut(context: BrowserContext, requests: string[] = []) {
	await context.route(/supabase\.co|127\.0\.0\.1:54321/, (route) => route.abort());
	await context.routeWebSocket(
		(url) => url.port === '1350',
		(socket) => socket.close()
	);
	await context.route('http://localhost:1350/v1/**', (route) => {
		requests.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
		return route.fulfill({ json: { activeSession: null, sessions: [] } });
	});
}

/**
 * Takes pages offline or back online the way a device does: the browser says it is offline
 * (including after a reload) and the API cannot be reached. The app itself still loads, as it
 * would from its service worker.
 */
async function offlineAware(context: BrowserContext) {
	await context.addInitScript(() => {
		if (sessionStorage.getItem('test-offline') !== '1') return;
		Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	});
}

async function setOnline(pages: Page[], online: boolean, server?: FakeServer) {
	if (server) server.pagesBlocked = !online;
	for (const page of pages) {
		await page.evaluate((value) => {
			sessionStorage.setItem('test-offline', value ? '0' : '1');
			Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
			window.dispatchEvent(new Event(value ? 'online' : 'offline'));
		}, online);
	}
}

async function open(context: BrowserContext) {
	const page = await context.newPage();
	await page.goto('/');
	await expect(editorOf(page)).toBeVisible();
	return page;
}

const text = (page: Page) => editorOf(page).innerText();

async function typeAtEnd(page: Page, value: string) {
	await editorOf(page).click();
	await page.keyboard.press('Control+End');
	await page.keyboard.type(value);
}

async function typeAtStart(page: Page, value: string) {
	await editorOf(page).click();
	await page.keyboard.press('Control+Home');
	await page.keyboard.type(value);
}

async function selectPageNamed(page: Page, name: RegExp | string) {
	await openPages(page);
	const target = page.getByRole('navigation', { name: 'Page tabs' }).getByRole('button', { name });
	// A page shared with you is listed under Shared with me (issue #52).
	if (!(await target.first().isVisible())) {
		await page.getByRole('button', { name: /^Shared with me/ }).click();
	}
	await target.first().click();
}

test('tabs of one browser type into one page together, keep every character, and show each other’s carets', async ({
	context
}) => {
	await signedOut(context);
	const first = await open(context);
	await editorOf(first).pressSequentially('base');
	await expect
		.poll(async () => (await readStored(first)).map((entry) => entry.content))
		.toEqual(['base']);

	const tabs = [first];
	for (let index = 1; index < 4; index += 1) {
		const tab = await open(context);
		await expect(editorOf(tab)).toHaveText('base');
		tabs.push(tab);
	}
	// Every tab types its own word at the same time.
	await Promise.all(tabs.map((tab, index) => typeAtEnd(tab, ` t${index}`)));
	// Characters typed at the same spot may interleave, so assert none were lost, not that words stay whole.
	const typed = [...' t0 t1 t2 t3'].sort().join('');
	for (const tab of tabs) {
		await expect
			.poll(async () => {
				const value = await text(tab);
				return value.startsWith('base') ? [...value.slice(4)].sort().join('') : value;
			})
			.toBe(typed);
	}
	const texts = await Promise.all(tabs.map(text));
	expect(new Set(texts).size).toBe(1);
	await expect
		.poll(async () => (await readStored(first)).map((entry) => entry.content))
		.toEqual([texts[0]]);

	// Each tab is shown as its own collaborator, at its caret.
	await first.bringToFront();
	await expect(first.locator('[data-remote-cursor^="Tab "]').first()).toBeAttached();
});

test('a tab that missed every notice merges its typing into the page instead of replacing it', async ({
	context
}) => {
	await signedOut(context);
	const listening = await open(context);
	await editorOf(listening).pressSequentially('shared line');
	const deaf = await context.newPage();
	await dropBroadcastNotices(deaf);
	await deaf.goto('/');
	await expect(editorOf(deaf)).toHaveText('shared line');

	await typeAtEnd(listening, ' from the listening tab');
	await expect(editorOf(deaf)).toHaveText('shared line');
	await typeAtStart(deaf, '>> ');
	await expect(editorOf(listening)).toHaveText('>> shared line from the listening tab');
	// The deaf tab reads the device again when it is looked at.
	await deaf.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(editorOf(deaf)).toHaveText('>> shared line from the listening tab');
});

test('deleting a page removes it from every tab, and a stale tab cannot bring it back', async ({
	context
}) => {
	await signedOut(context);
	const one = await open(context);
	await editorOf(one).pressSequentially('Keep me');
	await openPages(one);
	await one.getByRole('button', { name: 'New page' }).click();
	await editorOf(one).pressSequentially('Delete me');
	await expect
		.poll(async () => (await readStored(one)).map((entry) => entry.content))
		.toContain('Delete me');
	const deletedPage = (await readStored(one)).find((entry) => entry.content === 'Delete me')!;
	const two = await context.newPage();
	await dropBroadcastNotices(two);
	await two.goto('/');
	await expect(editorOf(two)).toHaveText('Delete me');

	await openPages(one);
	await one.getByRole('button', { name: 'Page menu for Delete me' }).click();
	await one.getByRole('menu').getByRole('button', { name: 'Delete', exact: true }).click();
	await one.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(editorOf(one)).toHaveText('Keep me');

	// The stale tab types into the deleted page; its save is refused and the page goes away.
	await typeAtEnd(two, ' again');
	await expect(editorOf(two)).toHaveText('Keep me');
	await expect
		.poll(async () =>
			(await readStored(one))
				.filter((entry) => entry.deletedAt === null)
				.map((entry) => entry.content)
		)
		.toEqual(['Keep me']);
	const retained = (await readStored(one)).find((entry) => entry.id === deletedPage.id);
	if (retained) {
		expect(retained.deletedAt).not.toBeNull();
		expect(retained.content).toBe('Delete me');
	}
});

test('signed out, pages stay in this browser and never reach the API', async ({ browser }) => {
	const requests: string[] = [];
	const context = await browser.newContext();
	await signedOut(context, requests);
	const page = await open(context);
	await editorOf(page).pressSequentially('Only here');
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.content))
		.toEqual(['Only here']);
	await expect(page.getByText('Not saved to an account')).toHaveCount(0);
	expect(requests.filter((entry) => !entry.includes('/auth/'))).toEqual([]);

	const other = await browser.newContext();
	await signedOut(other);
	const elsewhere = await open(other);
	await expect(editorOf(elsewhere)).toHaveText('');
	await context.close();
	await other.close();
});

test('a cold start with the network down shows the saved page at once and saves typing locally', async ({
	context
}) => {
	const server = new FakeServer();
	await server.attach(context, [accountA]);
	await rememberSignIn(context, accountA);
	await offlineAware(context);
	const page = await open(context);
	await editorOf(page).pressSequentially('Written online');
	await expect.poll(() => server.text([...server.pages.keys()][0] ?? '')).toBe('Written online');

	await setOnline([page], false, server);
	await page.reload();
	await expect(editorOf(page)).toHaveText('Written online', { timeout: 5000 });
	await typeAtEnd(page, ', then offline');
	await openSettings(page);
	await expect(page.getByRole('button', { name: 'Offline' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect
		.poll(async () => (await readStored(page)).map((entry) => [entry.content, entry.pending]))
		.toEqual([['Written online, then offline', true]]);

	await setOnline([page], true, server);
	await expect
		.poll(() => server.text([...server.pages.keys()][0]!), { timeout: 15000 })
		.toBe('Written online, then offline');
});

test('two devices of one account merge edits made offline at the same time', async ({
	browser
}) => {
	const server = new FakeServer();
	const laptop = await browser.newContext();
	const phone = await browser.newContext();
	await server.attach(laptop, [accountA]);
	await server.attach(phone, [accountA]);
	await rememberSignIn(laptop, accountA);
	await rememberSignIn(phone, accountA);
	const onLaptop = await open(laptop);
	await editorOf(onLaptop).pressSequentially('middle');
	await expect.poll(() => [...server.pages.values()].length).toBe(1);
	const pageId = [...server.pages.keys()][0]!;
	await expect.poll(() => server.text(pageId)).toBe('middle');
	const onPhone = await open(phone);
	await expect(editorOf(onPhone)).toHaveText('middle', { timeout: 15000 });

	await setOnline([onLaptop, onPhone], false, server);
	await typeAtStart(onLaptop, 'laptop ');
	await typeAtEnd(onPhone, ' phone');
	await setOnline([onLaptop, onPhone], true, server);
	await expect.poll(() => server.text(pageId), { timeout: 20000 }).toBe('laptop middle phone');
	await expect(editorOf(onLaptop)).toHaveText('laptop middle phone', { timeout: 20000 });
	await expect(editorOf(onPhone)).toHaveText('laptop middle phone', { timeout: 20000 });
	await laptop.close();
	await phone.close();
});

test('two people edit a shared page live and see each other’s named carets', async ({
	browser
}) => {
	const server = new FakeServer();
	const ann = await browser.newContext();
	const bea = await browser.newContext();
	await server.attach(ann, [accountA]);
	await server.attach(bea, [accountB]);
	await rememberSignIn(ann, accountA);
	await rememberSignIn(bea, accountB);
	const owner = await open(ann);
	await editorOf(owner).pressSequentially('Plans');
	await expect.poll(() => [...server.pages.keys()].length).toBe(1);
	const pageId = [...server.pages.keys()][0]!;
	await expect.poll(() => server.text(pageId)).toBe('Plans');
	server.share(pageId, accountB, 'edit');

	const editor = await open(bea);
	await expect(async () => {
		await editor.evaluate(() => window.dispatchEvent(new Event('focus')));
		await selectPageNamed(editor, /^Plans/);
		await expect(editorOf(editor)).toHaveText('Plans', { timeout: 2000 });
	}).toPass({ timeout: 20000 });
	await expect.poll(() => server.livePeers(pageId).length, { timeout: 15000 }).toBe(2);

	await typeAtEnd(editor, ' and notes');
	await expect(editorOf(owner)).toHaveText('Plans and notes', { timeout: 10000 });
	await typeAtStart(owner, 'Our ');
	await expect(editorOf(editor)).toHaveText('Our Plans and notes', { timeout: 10000 });
	await expect(editor.locator('[data-remote-cursor="Account A"]')).toBeAttached({ timeout: 10000 });
	await expect(owner.locator('[data-remote-cursor="Account B"]')).toBeAttached({ timeout: 10000 });
	await expect.poll(() => server.text(pageId)).toBe('Our Plans and notes');

	// Each person picks their own font; the other's caret stays at the end of the text in all.
	for (const font of ['Sans font', 'Serif font', 'Mono font']) {
		await openSettings(owner);
		await expect(owner.getByRole('button', { name: font })).toBeVisible();
		await expect
			.poll(() =>
				editorOf(owner).evaluate((element) => {
					const range = document.createRange();
					range.selectNodeContents(element.querySelector('.line')!);
					const caret = document.querySelector('[data-remote-cursor="Account B"]')!;
					const box = caret.getBoundingClientRect();
					return Math.abs(box.left + box.width / 2 - range.getBoundingClientRect().right);
				})
			)
			.toBeLessThan(1.5);
		await owner.getByRole('button', { name: font }).click();
		await owner.keyboard.press('Escape');
	}
	await ann.close();
	await bea.close();
});

test('revoked access removes the page on the next sync, with unsent edits; a re-grant brings back the server copy', async ({
	browser
}) => {
	const server = new FakeServer();
	server.register(accountB);
	server.addPage(accountA, '57b177d2-4a84-42df-873d-dbb8e45def49', 'Trip plans');
	const pageId = '57b177d2-4a84-42df-873d-dbb8e45def49';
	server.share(pageId, accountB, 'edit');
	const bea = await browser.newContext();
	await server.attach(bea, [accountB]);
	await rememberSignIn(bea, accountB);
	await offlineAware(bea);
	const page = await open(bea);
	await expect(async () => {
		await selectPageNamed(page, /^Trip plans/);
		await expect(editorOf(page)).toHaveText('Trip plans', { timeout: 2000 });
	}).toPass({ timeout: 20000 });

	// Offline, the page stays readable and editable on this device.
	await setOnline([page], false, server);
	await typeAtEnd(page, ', edited offline');
	server.unshare(pageId, accountB);
	// Each keystroke is its own queued IndexedDB write; reloading before the last lands keeps only a prefix.
	await expect
		.poll(async () => (await readStored(page)).find((entry) => entry.id === pageId)?.content)
		.toBe('Trip plans, edited offline');
	await page.reload();
	await expect(editorOf(page)).toHaveText('Trip plans, edited offline', { timeout: 10000 });

	await setOnline([page], true, server);
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.id), { timeout: 20000 })
		.not.toContain(pageId);
	await expect(editorOf(page)).not.toContainText('Trip plans');
	expect(server.text(pageId)).toBe('Trip plans');

	server.share(pageId, accountB, 'view');
	await expect(async () => {
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await selectPageNamed(page, /^Trip plans/);
		await expect(editorOf(page)).toHaveText('Trip plans', { timeout: 2000 });
	}).toPass({ timeout: 20000 });
	await expect(editorOf(page)).toHaveAttribute('aria-readonly', 'true');
	await bea.close();
});

test('an account that is not on screen keeps syncing its pages', async ({ context }) => {
	const server = new FakeServer();
	const device = await server.attach(context, [accountA]);
	device.signIn(accountB, { active: false });
	await rememberSignIn(context, accountA, [accountA, accountB]);
	const page = await context.newPage();
	await seedDevicePage(page, {
		scope: accountB.userId,
		id: '6c3b2a1e-5d4f-4a3b-9c2d-1e0f9a8b7c6d',
		content: 'Written as Account B, offline',
		pending: true
	});
	await page.goto('/');
	await expect(editorOf(page)).toBeVisible();
	await expect
		.poll(() => server.text('6c3b2a1e-5d4f-4a3b-9c2d-1e0f9a8b7c6d'), { timeout: 20000 })
		.toBe('Written as Account B, offline');
	expect(server.pages.get('6c3b2a1e-5d4f-4a3b-9c2d-1e0f9a8b7c6d')!.owner).toBe(accountB.userId);
	expect(
		server.requests.some(
			(request) => request.sessionId === accountB.sessionId && request.method === 'POST'
		)
	).toBe(true);
});

test('signing out sends unsent work first, and offline it asks before removing anything', async ({
	context
}) => {
	const server = new FakeServer();
	const device = await server.attach(context, [accountA]);
	await rememberSignIn(context, accountA);
	await offlineAware(context);
	const page = await open(context);
	await editorOf(page).pressSequentially('Must reach the account');
	await expect.poll(() => [...server.pages.values()].length).toBe(1);

	await setOnline([page], false, server);
	await typeAtEnd(page, ' before sign-out');
	await openSettings(page);
	await page.getByRole('button', { name: 'Logout' }).click();
	const prompt = page.getByRole('dialog', { name: 'Sign out without saving?' });
	await expect(prompt).toBeVisible();
	await prompt.getByRole('button', { name: 'Cancel' }).click();
	await expect(editorOf(page)).toHaveText('Must reach the account before sign-out');
	expect(device.logouts).toEqual([]);

	await setOnline([page], true, server);
	await openSettings(page);
	await page.getByRole('button', { name: 'Logout' }).click();
	await expect
		.poll(() => [...server.pages.values()].map((entry) => server.text(entry.id)))
		.toEqual(['Must reach the account before sign-out']);
	await expect.poll(() => device.logouts).toEqual([accountA.sessionId]);
	await expect
		.poll(async () => (await readStored(page)).filter((entry) => entry.scope === accountA.userId))
		.toEqual([]);
});

// Issue #75: sync status lives in the bottom right corner, and clicking it syncs now.
test('the corner shows the sync status, goes Offline offline, and syncs when clicked', async ({
	context
}) => {
	const server = new FakeServer();
	await server.attach(context, [accountA]);
	await rememberSignIn(context, accountA);
	await offlineAware(context);
	const page = await open(context);
	await editorOf(page).pressSequentially('Status check');
	await expect.poll(() => server.text([...server.pages.keys()][0] ?? '')).toBe('Status check');
	const status = page.getByRole('button', { name: /^Sync status:/ });
	await expect(status).toHaveAttribute('data-status', /^(live|synced)$/, { timeout: 10000 });

	await status.click();
	await expect(page.getByText('Sync complete')).toBeVisible();

	// The sync button is gone from the settings menu.
	await openSettings(page);
	const menu = page.getByRole('menu', { name: 'Editor settings' });
	await expect(menu.getByRole('button', { name: /^(Synced|Syncing|Sync error)/ })).toHaveCount(0);
	await page.keyboard.press('Escape');

	await setOnline([page], false, server);
	await expect(status).toHaveAttribute('data-status', 'offline');
	await expect(status).toHaveAccessibleName(/Offline/);
});

// Issue #49: Ctrl+S always answers, even when everything is already synced.
test('Ctrl+S signed in with nothing pending reports Sync complete', async ({ context }) => {
	const server = new FakeServer();
	await server.attach(context, [accountA]);
	await rememberSignIn(context, accountA);
	const page = await open(context);
	await editorOf(page).pressSequentially('Already synced');
	await expect.poll(() => server.text([...server.pages.keys()][0] ?? '')).toBe('Already synced');
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.pending))
		.toEqual([false]);
	const before = server.requests.length;
	// Hold the sync pass open to see the shortcut answer before it finishes.
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/v1/pages/feed**', async (route) => {
		await held;
		await route.fallback();
	});
	await page.keyboard.press('Control+s');
	await expect(page.getByText('Syncing…')).toBeVisible();
	await expect(page.getByText('Sync complete')).toHaveCount(0);
	release();
	await expect(page.getByText('Sync complete')).toBeVisible();
	// The shortcut starts a full pass of its own: the server sees a fresh feed request.
	expect(server.requests.slice(before).some((request) => request.path === '/pages/feed')).toBe(
		true
	);
});
