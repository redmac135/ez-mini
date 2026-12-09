import { expect, test, type Page } from 'playwright/test';
import * as Y from 'yjs';

const pageId = '57b177d2-4a84-42df-873d-dbb8e45def49';
const content = 'A train and a ferry';
const timestamp = '2026-06-01T00:00:00.000Z';

function pageSnapshot() {
	const doc = new Y.Doc();
	doc.clientID = 0;
	doc.getText('content').insert(0, content);
	return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

async function mockLinkVisitor(page: Page, role: 'view' | 'edit') {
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
		if (pathname === '/v1/auth/session' || pathname === '/v1/auth/accounts') {
			return route.fulfill({ json: { activeSession: null, sessions: [] } });
		}
		if (pathname === '/v1/links/resolve') {
			resolvedPath = `${searchParams.get('username')}/${searchParams.get('page')}?role=${searchParams.get('role')}`;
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
	return { writeLabels, getResolvedPath: () => resolvedPath };
}

test('a view URL opens read-only without a capability fragment or edit forwarding', async ({
	page
}) => {
	const visitor = await mockLinkVisitor(page, 'view');
	await page.goto('/bob-marley/trip-plans');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await expect(page).toHaveURL(/\/bob-marley\/trip-plans$/);
	expect(visitor.getResolvedPath()).toBe('bob-marley/trip-plans?role=view');

	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toContainText('view-only access');
	await expect(dialog.getByRole('button', { name: 'Copy edit link' })).toHaveCount(0);
	await expect(visitor.writeLabels).toEqual([]);
});

test('an edit URL uses a stable random fruit author and can be passed on', async ({ page }) => {
	const visitor = await mockLinkVisitor(page, 'edit');
	await page.goto('/bob-marley/trip-plans?access=edit');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	await editor.fill('Edited from the shared page');
	await expect.poll(() => visitor.writeLabels.length, { timeout: 10000 }).toBeGreaterThan(0);
	expect(visitor.writeLabels[0]).toBe('Mango');
	expect(visitor.getResolvedPath()).toBe('bob-marley/trip-plans?role=edit');

	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toContainText('Anyone with this URL can edit and pass it on.');
	await expect(dialog.getByRole('button', { name: 'Copy edit link' })).toBeVisible();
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
