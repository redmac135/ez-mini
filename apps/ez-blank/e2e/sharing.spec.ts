import { expect, test, type Page } from 'playwright/test';

const account = {
	sessionId: 'share-session',
	userId: 'share-account',
	email: 'account@example.com',
	displayName: 'Account',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};
const timestamp = '2026-06-01T00:00:00.000Z';
const note = {
	id: '57b177d2-4a84-42df-873d-dbb8e45def49',
	user_id: account.userId,
	title: 'Trip plans',
	content: 'A train and a ferry',
	created_at: timestamp,
	updated_at: timestamp,
	deleted_at: null,
	revision: 1
};

type Share = { email: string; role: 'view' | 'edit' };

async function seedAccount(page: Page, savedNote: boolean, online = true) {
	await page.addInitScript(
		({ account, savedNote, note, online }) => {
			localStorage.setItem('blank-last-auth-session', JSON.stringify(account));
			Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
			if (!savedNote) return;
			const request = indexedDB.open('blank', 1);
			request.onupgradeneeded = () => {
				const pages = request.result.createObjectStore('pages', { keyPath: ['userId', 'id'] });
				pages.createIndex('userId', 'userId');
				pages.createIndex('updatedAt', ['userId', 'updatedAt']);
				const settings = request.result.createObjectStore('settings', {
					keyPath: ['userId', 'key']
				});
				settings.createIndex('userId', 'userId');
				pages.put({
					id: note.id,
					userId: account.userId,
					title: note.title,
					content: note.content,
					createdAt: note.created_at,
					updatedAt: note.updated_at,
					deletedAt: null,
					isEphemeral: false,
					syncStatus: 'synced',
					serverRevision: note.revision
				});
			};
			request.onsuccess = () => request.result.close();
		},
		{ account, savedNote, note, online }
	);
}

async function mockOwner(
	page: Page,
	{ published = true, failListOnce = false, limitLookupOnce = false } = {}
) {
	const requests: string[] = [];
	const grants: Share[] = [];
	let shares: Share[] = [];
	let remote = published ? note : null;
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		const method = request.method();
		requests.push(`${method} ${path}`);
		if (path === '/v1/auth/session' || path === '/v1/auth/accounts') {
			return route.fulfill({ json: { activeSession: account, sessions: [account] } });
		}
		if (path === '/v1/pages/sync') {
			if (method === 'GET')
				return route.fulfill({ json: { pages: remote ? [remote] : [], cursor: '1' } });
			remote = { ...request.postDataJSON(), revision: (remote?.revision ?? 0) + 1 };
			return route.fulfill({ json: { conflict: false, page: remote } });
		}
		if (path === '/v1/pages/shared') return route.fulfill({ json: { pages: [] } });
		if (path === '/v1/pages/shares/lookup') {
			if (limitLookupOnce) {
				limitLookupOnce = false;
				return route.fulfill({ status: 429, json: { error: 'Too many account checks.' } });
			}
			const { email } = request.postDataJSON();
			return route.fulfill({ json: { exists: email === 'friend@example.com' } });
		}
		if (path.endsWith('/shares') && method === 'GET') {
			if (failListOnce) {
				failListOnce = false;
				return route.fulfill({
					status: 503,
					json: { error: 'Sharing is unavailable. Try again.' }
				});
			}
			return route.fulfill({ json: { shares } });
		}
		if (path.endsWith('/shares') && method === 'PUT') {
			const share: Share = request.postDataJSON();
			if (!remote || path !== `/v1/pages/${remote.id}/shares`) {
				return route.fulfill({ status: 404, json: { error: 'Page not found' } });
			}
			grants.push(share);
			shares = [...shares.filter((row) => row.email !== share.email), share];
			return route.fulfill({ json: { share } });
		}
		if (method === 'DELETE' && path.includes('/shares/')) {
			shares = shares.filter((row) => row.email !== decodeURIComponent(path.split('/').at(-1)!));
			return route.fulfill({ json: { removed: true } });
		}
		return route.fulfill({ json: {} });
	});
	return { requests, grants };
}

async function openShare(page: Page) {
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toBeVisible();
	return dialog;
}

test('existing and missing accounts get distinct chips; owner can grant, change and remove access', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 650 });
	await seedAccount(page, true);
	const { grants } = await mockOwner(page, { failListOnce: true });
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	const email = dialog.getByLabel('Email', { exact: true });
	await expect(email).toBeFocused();
	await expect(dialog.getByRole('alert')).toHaveText('Sharing is unavailable. Try again.');
	await dialog.getByRole('button', { name: 'Retry' }).click();
	await expect(dialog.getByText('Owner', { exact: true })).toBeVisible();
	await email.fill('not-an-email');
	await email.press('Enter');
	await expect(dialog.getByRole('alert')).toHaveText('Enter a valid email address.');
	await expect(email).toHaveValue('not-an-email');
	await email.fill('');
	await email.evaluate(
		(input, pasted) => {
			const data = new DataTransfer();
			data.setData('text/plain', pasted);
			input.dispatchEvent(
				new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
			);
		},
		` Friend@EXAMPLE.com, ${'unregistered'.repeat(10)}@example.com `
	);
	const missing = dialog.getByRole('button', { name: /^unregistered/ });
	await missing.hover();
	await expect(dialog.getByRole('tooltip')).toHaveText('No ez account');
	await missing.focus();
	await expect(missing).toHaveAccessibleDescription('No ez account');
	await missing.press('Escape');
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('tooltip')).toHaveCount(0);
	const noOverflow = await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth);
	expect(noOverflow).toBe(true);
	await dialog.getByRole('radio', { name: 'Can view' }).press('ArrowRight');
	await expect(dialog.getByRole('radio', { name: 'Can edit' })).toBeChecked();
	await dialog.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Can edit: friend@example.com' })).toBeVisible();
	expect(grants).toEqual([{ email: 'friend@example.com', role: 'edit' }]);
	await expect(dialog.getByRole('button', { name: 'Share', exact: true })).toBeDisabled();
	await email.focus();
	await email.press('Backspace');
	await expect(missing).toBeVisible();
	await email.press('Backspace');
	await expect(missing).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Can edit: friend@example.com' }).click();
	await expect(dialog.getByRole('menuitemradio', { name: /Can edit/ })).toBeFocused();
	await dialog.getByRole('menuitemradio', { name: 'Can view' }).click();
	await dialog.getByRole('button', { name: 'Can view: friend@example.com' }).click();
	await dialog.getByRole('menuitem', { name: 'Remove access' }).click();
	await expect(dialog.getByText('friend@example.com', { exact: true })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByRole('button', { name: 'Share page' })).toBeFocused();
});

test('typing checks only the committed address and a limited lookup can be retried', async ({
	page
}) => {
	await seedAccount(page, true);
	const { requests } = await mockOwner(page, { limitLookupOnce: true });
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	const email = dialog.getByLabel('Email', { exact: true });
	const lookups = () => requests.filter((request) => request === 'POST /v1/pages/shares/lookup');
	await email.pressSequentially('friend@example.com');
	expect(lookups()).toHaveLength(0);
	await email.press('Enter');
	await expect(dialog.getByRole('alert')).toHaveText(
		'Too many account checks. Wait a moment and try again.'
	);
	await expect(dialog.getByRole('button', { name: 'Share', exact: true })).toBeDisabled();
	await dialog.getByRole('button', { name: 'Retry' }).click();
	await expect(dialog.getByRole('button', { name: 'Share', exact: true })).toBeEnabled();
	await expect(dialog.getByRole('alert')).toHaveCount(0);
	expect(lookups()).toHaveLength(2);
});

test('sharing an unpublished page saves it before granting access', async ({ page }) => {
	await seedAccount(page, false);
	const { requests, grants } = await mockOwner(page, { published: false });
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	const dialog = await openShare(page);
	await dialog.getByLabel('Email', { exact: true }).fill('friend@example.com');
	await dialog.getByLabel('Email', { exact: true }).press(',');
	await dialog.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Can view: friend@example.com' })).toBeVisible();
	const write = requests.findIndex((request) => request === 'POST /v1/pages/sync');
	const grant = requests.findIndex((request) => /PUT .*\/shares$/.test(request));
	expect(write).toBeGreaterThanOrEqual(0);
	expect(grant).toBeGreaterThan(write);
	expect(grants).toEqual([{ email: 'friend@example.com', role: 'view' }]);
});

test('cached owner can open sharing offline, edit chips, and retry on reconnect', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 700 });
	await seedAccount(page, true, false);
	const { requests } = await mockOwner(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	await expect(dialog.getByText("You're offline. Sharing needs a connection.")).toBeVisible();
	await expect(dialog.getByText('Unavailable offline')).toBeVisible();
	const email = dialog.getByLabel('Email', { exact: true });
	await email.fill('friend@example.com');
	await email.press('Tab');
	await expect(dialog.getByRole('button', { name: 'Remove friend@example.com' })).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Share', exact: true })).toBeDisabled();
	await dialog.getByRole('button', { name: 'Retry' }).click();
	// The pre-existing account broadcast iframe is independent of opening Share.
	expect(requests.filter((request) => !request.endsWith('/auth/broadcast-frame'))).toEqual([]);
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
		window.dispatchEvent(new Event('online'));
	});
	await expect(dialog.getByRole('button', { name: 'Share', exact: true })).toBeEnabled();
	await expect(dialog.getByText('Owner', { exact: true })).toBeVisible();
});

test('recipient can read, gains edit access, and loses the cached page after revocation', async ({
	page
}) => {
	await seedAccount(page, false);
	let shared: (typeof note & { role: 'view' | 'edit' }) | null = {
		...note,
		user_id: 'other-account',
		role: 'view'
	};
	let sharedWrites = 0;
	let ownerWrites = 0;
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const { pathname } = new URL(route.request().url());
		const method = route.request().method();
		if (pathname === '/v1/auth/session' || pathname === '/v1/auth/accounts') {
			return route.fulfill({ json: { activeSession: account, sessions: [account] } });
		}
		if (pathname === '/v1/pages/sync') {
			if (method === 'POST') ownerWrites++;
			return route.fulfill({ json: { cursor: '1', pages: [] } });
		}
		if (pathname === '/v1/pages/shared' && method === 'POST') {
			sharedWrites++;
			const { content, title, expected_revision } = route.request().postDataJSON();
			if (!shared || shared.role !== 'edit' || expected_revision !== shared.revision) {
				return route.fulfill({ status: 403, json: { error: 'View only' } });
			}
			shared = { ...shared, content, title, revision: shared.revision + 1 };
			return route.fulfill({ json: { conflict: false, page: shared } });
		}
		if (pathname === '/v1/pages/shared')
			return route.fulfill({ json: { pages: shared ? [shared] : [] } });
		return route.fulfill({ json: {} });
	});
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	const sync = () => page.keyboard.press('Control+Shift+s');
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Open pages' }).click();
	await page.getByRole('button', { name: /Trip plans.*View only/ }).click();
	await expect(editor).toHaveText(note.content);
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await editor.press('End');
	await editor.press('Enter');
	await page.keyboard.type('not allowed');
	await expect(editor).toHaveText(note.content);
	expect(sharedWrites).toBe(0);
	shared = { ...shared!, role: 'edit' };
	await sync();
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	await editor.fill('Edited ferry plans');
	await sync();
	await expect.poll(() => shared?.content).toBe('Edited ferry plans');
	expect(sharedWrites).toBe(1);
	expect(ownerWrites).toBe(0);
	shared = null;
	await sync();
	await expect(editor).not.toHaveText('Edited ferry plans');
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Open pages' }).click();
	await expect(page.getByRole('button', { name: /Trip plans/ })).toHaveCount(0);
	expect(ownerWrites).toBe(0);
});
