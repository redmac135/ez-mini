import { expect, test, type Page } from 'playwright/test';
import * as Y from 'yjs';

const pageId = '57b177d2-4a84-42df-873d-dbb8e45def49';
const token = 'a'.repeat(64);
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
	let resolvedToken: string | null = null;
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
			resolvedToken = request.headers()['x-ez-page-link'] ?? null;
			return route.fulfill({
				json: {
					page_id: pageId,
					owner_id: 'owner',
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
						owner_id: 'owner',
						role,
						enabled: true,
						revision: head ? 2 : 1,
						head_seq: String(head),
						compacted_seq: '0',
						snapshot: snapshot,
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
	return { writeLabels, getResolvedToken: () => resolvedToken };
}

test('a view link opens its vanity URL read-only and offers no edit-link forwarding', async ({
	page
}) => {
	const visitor = await mockLinkVisitor(page, 'view');
	await page.goto(`/bob-marley/trip-plans#link=${token}`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await expect(page).toHaveURL(new RegExp(`/bob-marley/trip-plans#link=${token}`));
	expect(visitor.getResolvedToken()).toBe(token);

	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toContainText('view-only access');
	await expect(dialog.getByRole('button', { name: 'Copy edit link' })).toHaveCount(0);
	await expect(visitor.writeLabels).toEqual([]);
});

test('an edit link uses a stable random fruit author and can be passed on', async ({ page }) => {
	const visitor = await mockLinkVisitor(page, 'edit');
	await page.goto(`/bob-marley/trip-plans#link=${token}`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	await editor.fill('Edited from the shared page');
	await expect.poll(() => visitor.writeLabels.length, { timeout: 10000 }).toBeGreaterThan(0);
	expect(visitor.writeLabels[0]).toBe('Mango');

	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toContainText('Anyone with this link can edit and pass it on.');
	await expect(dialog.getByRole('button', { name: 'Copy edit link' })).toBeVisible();
});
