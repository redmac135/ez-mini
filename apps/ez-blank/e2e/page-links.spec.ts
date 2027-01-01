import { expect, test, type Page } from 'playwright/test';
import * as Y from 'yjs';
import { openPages, readStored } from './support/helpers';

const pageId = '57b177d2-4a84-42df-873d-dbb8e45def49';
const content = 'A train and a ferry';
const timestamp = '2026-06-01T00:00:00.000Z';

function pageSnapshot() {
	const doc = new Y.Doc();
	doc.clientID = 0;
	doc.getText('content').insert(0, content);
	return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

const unlistedKey = 'k7Zq3m9XcV2bN8wR5tY1uA4sD6fG0hJ_lPoIeWxQ';

/**
 * A server that grants what the real one does: a page with a public level gives that level to
 * everyone, and an unlisted key gives edit. publicLevel null is a private page with one key.
 */
async function mockLinkVisitor(
	page: Page,
	publicLevel: 'view' | 'edit' | null,
	options: { refuseWrites?: boolean } = {}
) {
	const grant = (key: string | undefined) =>
		key === unlistedKey ? ('edit' as const) : publicLevel;
	const requestUrls: string[] = [];
	const keyHeaders: Array<string | undefined> = [];
	const snapshot = pageSnapshot();
	let head = 0;
	const updates: Array<{ seq: string; update: string }> = [];
	const writeLabels: string[] = [];
	let resolvedPath: string | null = null;
	await page.addInitScript(() => {
		localStorage.setItem('ez.blank.anonymous-fruit-name.v1', 'Mango');
	});
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const request = route.request();
		const { pathname, searchParams } = new URL(request.url());
		requestUrls.push(request.url());
		const role = grant(request.headers()['x-ez-link-key']);
		if (pathname.startsWith('/v1/links/')) keyHeaders.push(request.headers()['x-ez-link-key']);
		if (pathname.startsWith('/v1/links/') && !role) {
			return route.fulfill({ status: 404, json: { error: 'Page link not found.' } });
		}
		if (pathname === '/v1/auth/session' || pathname === '/v1/auth/accounts') {
			return route.fulfill({ json: { activeSession: null, sessions: [] } });
		}
		if (pathname === '/v1/links/resolve') {
			resolvedPath = searchParams.toString();
			return route.fulfill({
				json: {
					page_id: pageId,
					role,
					title: 'Trip plans',
					content,
					revision: 1,
					updated_at: timestamp,
					crdt_enabled: true,
					username_slug: 'bob-marley',
					page_slug: 'trip-plans'
				}
			});
		}
		if (pathname === `/v1/links/${pageId}/doc`) {
			if (request.method() === 'GET') {
				const since = BigInt(searchParams.get('since_seq') ?? '0');
				return route.fulfill({
					json: {
						page_id: pageId,
						role,
						enabled: true,
						revision: head ? 2 : 1,
						head_seq: String(head),
						compacted_seq: '0',
						snapshot,
						updates: updates.filter((update) => BigInt(update.seq) > since)
					}
				});
			}
			if (request.method() === 'POST' && options.refuseWrites) {
				return route.fulfill({ status: 403, json: { error: 'Editing is not allowed.' } });
			}
			if (request.method() === 'POST') {
				writeLabels.push(request.headers()['x-ez-author-label'] ?? '');
				const update = request.postDataJSON().update as string;
				head += 1;
				updates.push({ seq: String(head), update });
				return route.fulfill({ json: { seq: String(head), revision: 2 } });
			}
		}
		if (pathname === '/v1/pages/sync') return route.fulfill({ json: { cursor: '0', pages: [] } });
		return route.fulfill({ json: {} });
	});
	return { writeLabels, requestUrls, keyHeaders, getResolvedPath: () => resolvedPath };
}

test('a public view URL opens read-only and sends no key', async ({ page }) => {
	const visitor = await mockLinkVisitor(page, 'view');
	await page.goto('/bob-marley/trip-plans');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await expect(page).toHaveURL(/\/bob-marley\/trip-plans$/);
	expect(visitor.getResolvedPath()).toBe('username=bob-marley&page=trip-plans');
	expect(visitor.keyHeaders.every((value) => value === undefined)).toBe(true);

	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toContainText('View access');
	await expect(dialog.getByRole('button', { name: 'Copy edit link' })).toHaveCount(0);
	await expect(visitor.writeLabels).toEqual([]);
});

test('an unlisted edit URL sends its key only in a header, edits as a fruit author and can be passed on', async ({
	page,
	browserName
}) => {
	test.skip(browserName !== 'chromium', 'A test can only allow the clipboard in Chromium');
	const visitor = await mockLinkVisitor(page, null);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto(`/share#${unlistedKey}`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	await editor.fill('Edited from the shared page');
	await expect.poll(() => visitor.writeLabels.length, { timeout: 10000 }).toBeGreaterThan(0);
	expect(visitor.writeLabels[0]).toBe('Mango');
	// An unlisted link names neither the account nor the page, so renaming either cannot break it.
	expect(visitor.getResolvedPath()).toBe('');
	expect(
		visitor.requestUrls.filter((url) => url.includes('/doc') && /username|page=/.test(url))
	).toEqual([]);
	expect(visitor.keyHeaders.length).toBeGreaterThan(2);
	expect(visitor.keyHeaders.every((value) => value === unlistedKey)).toBe(true);
	expect(visitor.requestUrls.filter((url) => url.includes(unlistedKey))).toEqual([]);

	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toContainText('Edit access');
	await dialog.getByRole('button', { name: 'Copy edit link' }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toMatch(new RegExp(`/share#${unlistedKey}$`));
	await expect(dialog.getByRole('status')).toHaveText('Edit URL copied');
});

test('another page leaves the link, and back returns to it', async ({ page }) => {
	await mockLinkVisitor(page, null);
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.pressSequentially('Private notes');
	await expect.poll(async () => (await readStored(page)).length).toBe(1);
	await page.goto(`/share#${unlistedKey}`);
	await expect(editor).toHaveText(content, { timeout: 20000 });
	const steps = await page.evaluate(() => history.length);
	await expect(page).toHaveURL(new RegExp(`/share#${unlistedKey}$`));

	await openPages(page);
	await page.getByRole('button', { name: 'Private notes', exact: true }).click();
	await expect(editor).toHaveText('Private notes');
	await expect(page).toHaveURL(/\/$/);
	expect(await page.evaluate(() => history.length)).toBe(steps + 1);
	await page.goBack();
	await expect(editor).toHaveText(content);
	await expect(page).toHaveURL(new RegExp(`/share#${unlistedKey}$`));
	await page.goForward();
	await expect(editor).toHaveText('Private notes');

	// The link doesn't come back over the page by itself.
	await page.reload();
	await expect(editor).toHaveText('Private notes', { timeout: 20000 });
	await page.goBack();
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(page).toHaveURL(new RegExp(`/share#${unlistedKey}$`));
});

test('?access=edit no longer grants edit access', async ({ page }) => {
	const visitor = await mockLinkVisitor(page, 'view');
	await page.goto('/bob-marley/trip-plans?access=edit');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	expect(visitor.getResolvedPath()).toBe('username=bob-marley&page=trip-plans');
	expect(visitor.writeLabels).toEqual([]);
});

test('a wrong or revoked key on a private page opens nothing', async ({ page }) => {
	const visitor = await mockLinkVisitor(page, null);
	const wrongKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
	await page.goto(`/share#${wrongKey}`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await expect(page.getByRole('alert')).toBeVisible();
	await expect(editor).not.toContainText(content);
	expect(visitor.keyHeaders).toContain(wrongKey);
	expect(visitor.keyHeaders).not.toContain(unlistedKey);
});

test('the fragment of a public URL is an anchor, never sent as a key', async ({ page }) => {
	const visitor = await mockLinkVisitor(page, 'view');
	await page.goto('/bob-marley/trip-plans#AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(content, {
		timeout: 20000
	});
	expect(visitor.keyHeaders.length).toBeGreaterThan(0);
	expect(visitor.keyHeaders.every((value) => value === undefined)).toBe(true);
});

test('opening a public URL offline keeps the app local and offers retry', async ({ page }) => {
	let resolveRequests = 0;
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	});
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === '/v1/links/resolve') resolveRequests += 1;
		return route.fulfill({ json: { activeSession: null, sessions: [], pages: [], cursor: '0' } });
	});
	await page.goto('/bob-marley/trip-plans');
	await expect(page.getByRole('alert')).toContainText('You are offline. Reconnect and retry');
	expect(resolveRequests).toBe(0);
	await expect(page).toHaveURL(/\/bob-marley\/trip-plans$/);
});

test('guessing an unshared page URL never loads its document', async ({ page }) => {
	let documentRequests = 0;
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === '/v1/auth/session' || pathname === '/v1/auth/accounts') {
			return route.fulfill({ json: { activeSession: null, sessions: [] } });
		}
		if (pathname === '/v1/links/resolve') {
			return route.fulfill({ status: 404, json: { error: 'Page link not found.' } });
		}
		if (pathname.startsWith('/v1/links/') && pathname.endsWith('/doc')) documentRequests += 1;
		return route.fulfill({ json: { cursor: '0', pages: [] } });
	});
	await page.goto('/alice/guessable-secret');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await expect(editor).not.toContainText(content);
	expect(documentRequests).toBe(0);
});

// Issue #49: a signed-out Ctrl+S reports only what reached the server for shared pages.
test('signed-out Ctrl+S reports shared pages synced although a private page stays unsent', async ({
	page
}) => {
	const visitor = await mockLinkVisitor(page, null);
	await page.goto('/');
	await page.getByRole('textbox', { name: 'Markdown editor' }).pressSequentially('Private notes');
	await page.goto(`/share#${unlistedKey}`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await editor.fill('Edited from the shared page');
	await expect.poll(() => visitor.writeLabels.length, { timeout: 10000 }).toBeGreaterThan(0);
	await page.keyboard.press('Control+s');
	await expect(
		page.getByText('Shared pages synced. Sign in to sync your other pages across devices.')
	).toBeVisible();
});

test('signed-out Ctrl+S does not report success while a shared edit was refused', async ({
	page
}) => {
	await mockLinkVisitor(page, null, { refuseWrites: true });
	await page.goto(`/share#${unlistedKey}`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await editor.fill('Edited from the shared page');
	await page.keyboard.press('Control+s');
	await expect(page.getByText('Sync finished, but some changes are still pending.')).toBeVisible();
	await expect(page.getByText(/Shared pages synced/)).toHaveCount(0);
});
