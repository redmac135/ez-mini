import { expect, test, type Locator, type Page } from 'playwright/test';
import {
	FakeServer,
	accountA,
	accountB,
	batchAnswer,
	pageUpdate,
	readStored,
	rememberSignIn
} from './support/fake-server';
import { openPages } from './support/helpers';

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

type Share = { email: string; role: 'view' | 'edit'; pending?: boolean };

/** The note's text as one document update, shared by the device copy and the server copy. */
const noteUpdate = pageUpdate(note.content, note.title);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

async function seedAccount(page: Page, savedNote: boolean, online = true) {
	await page.addInitScript(
		({ account, savedNote, note, online, update }) => {
			localStorage.setItem('blank-last-auth-session', JSON.stringify(account));
			Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
			if (!savedNote || sessionStorage.getItem('seeded')) return;
			sessionStorage.setItem('seeded', '1');
			const request = indexedDB.open('blank-pages', 1);
			request.onupgradeneeded = () => {
				const db = request.result;
				db.createObjectStore('pages', { keyPath: ['scope', 'id'] }).createIndex('scope', 'scope');
				const updates = db.createObjectStore('updates', { keyPath: 'key', autoIncrement: true });
				updates.createIndex('page', ['scope', 'pageId']);
				updates.createIndex('pending', ['scope', 'pending']);
				updates.createIndex('scope', 'scope');
				db.createObjectStore('settings', { keyPath: ['scope', 'key'] });
			};
			request.onsuccess = () => {
				const tx = request.result.transaction(['pages', 'updates'], 'readwrite');
				tx.objectStore('pages').put({
					scope: account.userId,
					id: note.id,
					access: 'owner',
					createdAt: note.created_at,
					updatedAt: note.updated_at,
					deletedAt: null,
					remote: true,
					serverSeq: '1'
				});
				tx.objectStore('updates').add({
					scope: account.userId,
					pageId: note.id,
					update: new Uint8Array(update),
					pending: 0
				});
				tx.oncomplete = () => request.result.close();
			};
		},
		{ account, savedNote, note, online, update: [...noteUpdate] }
	);
}

async function mockOwner(
	page: Page,
	{ published = true, failListOnce = false, limitLookupOnce = false, failInviteOnce = false } = {}
) {
	const requests: string[] = [];
	const grants: Share[] = [];
	const invitations: Share[] = [];
	let shares: Share[] = [];
	let pageLinks: Array<{
		id: string;
		role: 'view' | 'edit';
		label: string;
		created_at: string;
		last_used_at: string | null;
	}> = [];
	let publicLevel = 'private';
	let keyCounter = 0;
	const usernameSlug: string | null = 'account';
	let pageSlug: string | null = null;
	let remote: typeof note | null = published ? note : null;
	// The server's update log for the note: its text, when it is published.
	const serverLog: Uint8Array[] = published ? [noteUpdate] : [];
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		const method = request.method();
		requests.push(`${method} ${path}`);
		if (path === '/v1/auth/session' || path === '/v1/auth/accounts') {
			return route.fulfill({ json: { activeSession: account, sessions: [account] } });
		}
		if (path === '/v1/auth/logout') {
			return route.fulfill({ json: { activeSession: null, sessions: [] } });
		}
		if (path === '/v1/pages/feed') {
			return route.fulfill({
				json: {
					pages: remote
						? [
								{
									id: remote.id,
									title: note.title,
									created_at: remote.created_at,
									updated_at: remote.updated_at,
									deleted_at: null,
									head_seq: String(serverLog.length)
								}
							]
						: [],
					cursor: String(serverLog.length + 1)
				}
			});
		}
		if (path === '/v1/pages/shared') return route.fulfill({ json: { pages: [] } });
		if (path === '/v1/pages/docs' && method === 'POST') {
			return route.fulfill({
				json: batchAnswer(request.postDataJSON(), (id, since) =>
					remote && remote.id === id
						? {
								role: 'owner',
								head_seq: String(serverLog.length),
								snapshot: null,
								updates: serverLog
									.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
									.slice(since)
							}
						: null
				)
			});
		}
		const docMatch = /^\/v1\/pages\/([^/]+)\/doc$/.exec(path);
		if (docMatch) {
			if (method === 'POST') {
				const body = request.postDataJSON();
				if (body.create && !remote) {
					remote = { ...note, id: docMatch[1]!, created_at: body.created_at };
				}
				if (!remote || remote.id !== docMatch[1]) {
					return route.fulfill({ status: 404, json: { error: 'page not found' } });
				}
				serverLog.push(new Uint8Array(Buffer.from(body.update, 'base64')));
				return route.fulfill({ json: { seq: String(serverLog.length), revision: 1 } });
			}
			if (!remote || remote.id !== docMatch[1]) {
				return route.fulfill({ status: 404, json: { error: 'page not found' } });
			}
			const since = Number(new URL(request.url()).searchParams.get('since_seq') ?? 0);
			return route.fulfill({
				json: {
					page_id: remote.id,
					role: 'owner',
					head_seq: String(serverLog.length),
					snapshot: null,
					updates: serverLog
						.map((update, index) => ({ seq: String(index + 1), update: b64(update) }))
						.slice(since)
				}
			});
		}
		if (path === '/v1/links/resolve') {
			const params = new URL(request.url()).searchParams;
			if (
				!remote ||
				publicLevel === 'private' ||
				params.get('username') !== usernameSlug ||
				params.get('page') !== pageSlug
			) {
				return route.fulfill({ status: 404, json: { error: 'Page link not found.' } });
			}
			return route.fulfill({
				json: {
					page_id: remote.id,
					role: publicLevel,
					title: note.title,
					content: note.content,
					revision: 1,
					updated_at: remote.updated_at,
					crdt_enabled: true,
					username_slug: usernameSlug,
					page_slug: pageSlug
				}
			});
		}
		const linkPageId = /^\/v1\/pages\/([^/]+)\/(?:links|slug)/.exec(path)?.[1] ?? note.id;
		if (path === `/v1/pages/${linkPageId}/links`) {
			if (method === 'GET') {
				return route.fulfill({ json: { public: publicLevel, keys: pageLinks } });
			}
			if (remote?.id !== linkPageId) {
				return route.fulfill({
					status: 422,
					json: { error: 'Page must be synced before creating a link.' }
				});
			}
			const { role, label } = request.postDataJSON();
			keyCounter += 1;
			const created = {
				id: `00000000-0000-4000-8000-00000000000${keyCounter}`,
				role,
				label,
				key: `fake-secret-key-number-${keyCounter}-abcdefghijklmnop`,
				created_at: timestamp,
				last_used_at: null
			};
			pageLinks = [...pageLinks, created];
			return route.fulfill({ json: created });
		}
		if (path === `/v1/pages/${linkPageId}/links/public`) {
			publicLevel = request.postDataJSON().level;
			return route.fulfill({
				json: { public: publicLevel, username_slug: usernameSlug, page_slug: pageSlug }
			});
		}
		const revokeMatch = new RegExp(`^/v1/pages/${linkPageId}/links/([0-9a-f-]{36})$`).exec(path);
		if (revokeMatch) {
			if (method === 'PATCH') {
				const { role } = request.postDataJSON();
				pageLinks = pageLinks.map((link) =>
					link.id === revokeMatch[1] ? { ...link, role } : link
				);
				return route.fulfill({ json: { changed: true, role } });
			}
			if (method === 'DELETE') pageLinks = pageLinks.filter((link) => link.id !== revokeMatch[1]);
			return route.fulfill({ json: { removed: true } });
		}
		if (path === `/v1/pages/${linkPageId}/slug`) {
			if (method === 'GET') {
				const requestedSlug = new URL(request.url()).searchParams.get('slug');
				if (requestedSlug !== null) {
					const normalized = requestedSlug
						.trim()
						.toLowerCase()
						.replace(/[^a-z0-9]+/g, '-')
						.replace(/^-|-$/g, '');
					return route.fulfill({
						json: { available: normalized !== 'taken-name', slug: normalized }
					});
				}
				return route.fulfill({ json: { slug: pageSlug, username_slug: usernameSlug } });
			}
			const requestedSlug = request.postDataJSON().slug as string;
			pageSlug = requestedSlug
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '');
			return route.fulfill({ json: { slug: pageSlug } });
		}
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
			const body: Share = request.postDataJSON();
			const share = {
				...body,
				...(shares.find((row) => row.email === body.email)?.pending ? { pending: true } : {})
			};
			if (!remote || path !== `/v1/pages/${remote.id}/shares`) {
				return route.fulfill({ status: 404, json: { error: 'Page not found' } });
			}
			grants.push(share);
			shares = [...shares.filter((row) => row.email !== share.email), share];
			return route.fulfill({ json: { share } });
		}
		if (method === 'POST' && path === `/v1/pages/${remote?.id}/invitations`) {
			const invitation: Share = request.postDataJSON();
			invitations.push(invitation);
			if (failInviteOnce) {
				failInviteOnce = false;
				return route.fulfill({
					status: 502,
					json: { error: 'Could not send the invitation. Try again.' }
				});
			}
			const share = { ...invitation, pending: true };
			shares = [...shares.filter((row) => row.email !== share.email), share];
			return route.fulfill({ json: { share } });
		}
		if (method === 'DELETE' && path.includes('/shares/')) {
			shares = shares.filter((row) => row.email !== decodeURIComponent(path.split('/').at(-1)!));
			return route.fulfill({ json: { removed: true } });
		}
		return route.fulfill({ json: {} });
	});
	return { requests, grants, invitations };
}

async function expectContentInsideDialog(dialog: Locator) {
	const overflowing = await dialog.evaluate((element) => {
		const bounds = element.getBoundingClientRect();
		return [element, ...element.querySelectorAll('*')]
			.filter(
				(node) =>
					node.scrollWidth > node.clientWidth + 1 &&
					getComputedStyle(node).overflowX !== 'hidden' &&
					getComputedStyle(node).overflowX !== 'clip'
			)
			.map((node) => node.className)
			.concat(
				[...element.querySelectorAll('[role="radio"], label, h3')]
					.filter((node) => {
						const box = node.getBoundingClientRect();
						return box.left < bounds.left || box.right > bounds.right;
					})
					.map((node) => node.textContent ?? '')
			);
	});
	expect(overflowing).toEqual([]);
}

async function openShare(page: Page) {
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Share page' }).click();
	await expect(page.getByRole('dialog', { name: 'Share' })).toBeVisible();
	// The dialog's title follows the view it shows (issue #74).
	return page.getByRole('dialog');
}

/** Opens one view of the owner's Share dialog: General access, Unlisted links or Invite people. */
async function shareView(dialog: Locator, name: string) {
	await dialog.getByRole('button', { name: new RegExp(`^${name}`) }).click();
	await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible();
}

async function backToShare(dialog: Locator) {
	await dialog.getByRole('button', { name: 'Back to Share' }).click();
	await expect(dialog.getByRole('heading', { name: 'Share', exact: true })).toBeVisible();
}

test('mixed batch grants existing accounts and retries, updates, and cancels pending invitations', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 650 });
	await seedAccount(page, true);
	const { grants, invitations } = await mockOwner(page, {
		failListOnce: true,
		failInviteOnce: true
	});
	const unregistered = `${'unregistered'.repeat(5)}@long-domain.example.com`;
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	await shareView(dialog, 'Invite people');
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
	await email.evaluate((input, pasted) => {
		const data = new DataTransfer();
		data.setData('text/plain', pasted);
		input.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
	}, ` Friend@EXAMPLE.com, ${unregistered} `);
	const missing = dialog.getByRole('button', { name: /^unregistered/ });
	await missing.hover();
	await expect(dialog.getByRole('tooltip')).toHaveText('No ez account');
	await missing.focus();
	await expect(missing).toHaveAccessibleDescription('No ez account');
	await missing.press('Escape');
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('tooltip')).toHaveCount(0);
	await expectContentInsideDialog(dialog);
	await dialog.getByRole('radio', { name: 'Can view' }).press('ArrowRight');
	await expect(dialog.getByRole('radio', { name: 'Can edit' })).toBeChecked();
	await dialog.getByRole('button', { name: 'Invite', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Can edit: friend@example.com' })).toBeVisible();
	await expect(dialog.getByRole('alert')).toContainText('Could not send the invitation.');
	await expect(dialog.getByText('Invited', { exact: true })).toHaveCount(0);
	await email.focus();
	await email.press('Backspace');
	await expect(missing).toBeVisible();
	await email.press('Backspace');
	await expect(missing).toHaveCount(0);
	await email.fill(unregistered);
	await email.press('Enter');
	await dialog.getByRole('button', { name: 'Invite', exact: true }).click();
	const pending = dialog.getByRole('listitem').filter({ hasText: unregistered });
	await expect(pending.getByText('Invited', { exact: true })).toBeVisible();
	await expect(missing).toHaveCount(0);
	expect(grants).toEqual([{ email: 'friend@example.com', role: 'edit' }]);
	await expectContentInsideDialog(dialog);
	expect(invitations).toEqual([
		{ email: unregistered, role: 'edit' },
		{ email: unregistered, role: 'edit' }
	]);
	await pending.getByRole('button', { name: /^Can edit/ }).click();
	await dialog.getByRole('menuitemradio', { name: 'Can view' }).click();
	await pending.getByRole('button', { name: /^Can view/ }).click();
	await dialog.getByRole('menuitem', { name: 'Remove access' }).click();
	await expect(pending).toHaveCount(0);
	expect(invitations).toHaveLength(2);
	await dialog.getByRole('button', { name: 'Can edit: friend@example.com' }).click();
	await expect(dialog.getByRole('menuitemradio', { name: /Can edit/ })).toBeFocused();
	await dialog.getByRole('menuitemradio', { name: 'Can view' }).click();
	await dialog.getByRole('button', { name: 'Can view: friend@example.com' }).click();
	await dialog.getByRole('menuitem', { name: 'Remove access' }).click();
	await expect(dialog.getByText('friend@example.com', { exact: true })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByRole('button', { name: 'Share page' })).toBeFocused();
});

test('issue #73: a public page shows its address without reloading the editor', async ({
	page
}) => {
	await seedAccount(page, true);
	await mockOwner(page);
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(note.content, { timeout: 20000 });
	await page.evaluate(
		() => ((window as unknown as { addressTest: string }).addressTest = 'still open')
	);
	const dialog = await openShare(page);
	await shareView(dialog, 'General access');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await dialog.getByRole('radio', { name: 'Public view', exact: true }).check();
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(page).toHaveURL(/\/account\/trip-plans$/);
	await expect(editor).toHaveText(note.content);
	await expect(
		page.evaluate(() => (window as unknown as { addressTest?: string }).addressTest)
	).resolves.toBe('still open');

	await page.goto('/');
	await expect(editor).toHaveText(note.content, { timeout: 20000 });
	await expect(page).toHaveURL(/\/account\/trip-plans$/);

	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(page).toHaveURL(/\/$/);
	await openPages(page);
	await page.getByRole('button', { name: 'Trip plans', exact: true }).click();
	await expect(page).toHaveURL(/\/account\/trip-plans$/);

	await page.evaluate(() => {
		const observed = window as unknown as { addressFailureShown: boolean };
		observed.addressFailureShown = false;
		new MutationObserver(() => {
			if (document.body.textContent?.includes('Address lookup unavailable.')) {
				observed.addressFailureShown = true;
			}
		}).observe(document.body, { childList: true, subtree: true, characterData: true });
	});
	await page.route(`**/v1/pages/${note.id}/links`, (route) =>
		route.fulfill({ status: 503, json: { error: 'Address lookup unavailable.' } })
	);
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await openPages(page);
	const failedLookup = page.waitForResponse(
		(response) => response.url().endsWith(`/v1/pages/${note.id}/links`) && response.status() === 503
	);
	await page.getByRole('button', { name: 'Trip plans', exact: true }).click();
	await (await failedLookup).finished();
	await expect(editor).toHaveText(note.content);

	await page.unroute(`**/v1/pages/${note.id}/links`);
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(
		page.evaluate(() => (window as unknown as { addressFailureShown: boolean }).addressFailureShown)
	).resolves.toBe(false);
	await openPages(page);
	await page.getByRole('button', { name: 'Trip plans', exact: true }).click();
	await expect(page).toHaveURL(/\/account\/trip-plans$/);
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Logout' }).click();
	await expect(page).toHaveURL(/\/$/);
});

test('owners save canonical page URLs, set the public level and manage revocable unlisted links', async ({
	page
}) => {
	await seedAccount(page, true);
	await mockOwner(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	await shareView(dialog, 'General access');
	const pageUrl = dialog.getByRole('textbox', { name: /\/account\// });
	await expect(pageUrl).toHaveValue('trip-plans');
	await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
	await expect(dialog.getByText('Address saved')).toHaveCount(0);
	await pageUrl.fill('taken-name');
	await expect(dialog.getByText('Address unavailable')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
	await pageUrl.fill('Trip Plans');
	await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog.getByText('Address saved')).toBeVisible();
	await pageUrl.fill('Trip Plans 2');
	await expect(dialog.getByText('Address saved')).toHaveCount(0);
	await pageUrl.fill('trip-plans');

	// Every level applies at once, public edit too: nothing asks first.
	const level = (name: string) => dialog.getByRole('radio', { name, exact: true });
	await expect(level('Private')).toBeChecked();
	await level('Public view').check();
	await expect(level('Public view')).toBeChecked();
	const applied = page.waitForRequest((request) => request.url().endsWith('/links/public'));
	await level('Public edit').check();
	expect((await applied).postDataJSON()).toEqual({ level: 'edit' });
	await expect(level('Public edit')).toBeChecked();
	await expect(dialog.getByRole('heading', { name: 'General access', exact: true })).toBeVisible();
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await level('Private').check();
	await expect(level('Private')).toBeChecked();

	// Each unlisted link has its own label and role. Its URL names no account or page.
	await backToShare(dialog);
	await shareView(dialog, 'Unlisted links');
	await dialog.getByLabel('Label').fill('Design review');
	await dialog.getByLabel('Access', { exact: true }).selectOption('edit');
	await dialog.getByRole('button', { name: 'Create & copy link' }).click();
	const editUrl = dialog.getByRole('textbox', { name: 'Design review link URL' });
	await expect(editUrl).toHaveValue(/\/share#fake-secret-key-number-1-/);
	await expect(editUrl).not.toHaveValue(/trip-plans|account|access=edit/);
	await dialog.getByLabel('Label').fill('Reviewers');
	await dialog.getByRole('button', { name: 'Create & copy link' }).click();
	await expect(dialog.getByRole('textbox', { name: 'Reviewers link URL' })).toHaveValue(
		/#fake-secret-key-number-2-/
	);
	await expect(dialog.getByRole('heading', { name: 'Active links (2)' })).toBeVisible();
	const row = (label: string) => dialog.locator('.link-row').filter({ hasText: label });
	await expect(row('Design review')).toContainText('Can edit');

	// Change access swaps view and edit at once, with no chooser; revoke removes the row.
	await row('Design review')
		.getByRole('button', { name: /^Options for/ })
		.click();
	await dialog.getByRole('menuitem', { name: 'Change access' }).click();
	await expect(row('Design review')).toContainText('Can view');
	await row('Reviewers')
		.getByRole('button', { name: /^Options for/ })
		.click();
	await dialog.getByRole('menuitem', { name: 'Revoke' }).click();
	await expect(dialog.locator('.link-row')).toHaveCount(1);
	await expect(dialog.getByRole('textbox', { name: 'Reviewers link URL' })).toHaveCount(0);

	// Each link's URL is always shown, selects whole on click and is the only copy control.
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await dialog.getByRole('button', { name: 'Done' }).click();
	const reopened = await openShare(page);
	await expect(reopened.getByRole('button', { name: /^Unlisted links.*1 active/ })).toBeVisible();
	await shareView(reopened, 'Unlisted links');
	await expect(reopened.locator('.link-row')).toHaveCount(1);
	const reopenedUrl = reopened.getByRole('textbox', { name: 'Design review link URL' });
	await expect(reopenedUrl).toHaveValue(/\/share#fake-secret-key-number-1-/);
	await reopenedUrl.click();
	expect(
		await reopenedUrl.evaluate(
			(input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!
		)
	).toBe((await reopenedUrl.inputValue()).length);
	await expect(reopened.locator('.slug-field > p')).toHaveCount(0);
	await expect(reopened.getByRole('button', { name: /^Copy link/ })).toHaveCount(0);
	const copy = reopened.getByRole('button', { name: 'Copy URL for Design review' });
	await copy.click();
	await expect(copy.locator('path[d^="M3 8.5"]')).toHaveCount(1);
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toMatch(/\/share#fake-secret-key-number-1-/);
});

/** Notes every shake of Save from here on, by its keyframes. */
async function watchShakes(page: Page) {
	await page.addInitScript(() => {
		const seen: string[] = [];
		(window as unknown as { shakes: string[] }).shakes = seen;
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			if (this.matches('.save')) seen.push(Object.keys(args[0] ?? {}).join());
			return animate.apply(this, args);
		};
	});
}
const shakes = (page: Page) =>
	page.evaluate(() => (window as unknown as { shakes: string[] }).shakes);

test('an unsaved address makes Save stand out, and a public level shakes it instead of applying', async ({
	page
}) => {
	await watchShakes(page);
	await seedAccount(page, true);
	const { requests } = await mockOwner(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	for (const theme of ['light', 'dark']) {
		await page.evaluate((next) => (document.body.dataset.theme = next), theme);
		const dialog = await openShare(page);
		await shareView(dialog, 'General access');
		const address = dialog.locator('#page-link-slug');
		const save = dialog.getByRole('button', { name: 'Save', exact: true });
		// The link settings have been read once the field holds an address.
		await expect(address).toHaveValue(/-plans$/);
		await address.fill(`${theme}-plans`);
		// Save is filled with the text colour: white-ish on dark, black on light.
		await expect(save).toBeEnabled();
		await expect
			.poll(() =>
				save.evaluate((button) => {
					const colours = getComputedStyle(button);
					const probe = document.createElement('span');
					probe.style.color = 'var(--color-fg)';
					button.append(probe);
					const ink = getComputedStyle(probe).color;
					probe.remove();
					return colours.backgroundColor === ink && colours.opacity === '1';
				})
			)
			.toBe(true);
		// The words that used to explain it are gone; the greyed options point at Save.
		const level = (name: string) => dialog.getByRole('radio', { name, exact: true });
		await expect(dialog.getByText('Who can open this page')).toHaveCount(0);
		await expect(level('Public view')).toHaveAttribute('aria-disabled', 'true');
		await expect(level('Public view')).toHaveAccessibleDescription(/Save the address first/);
		const before = (await shakes(page)).length;
		// On the words, on the circle, and from the keyboard.
		await dialog.getByText('Public view', { exact: true }).click({ force: true });
		await level('Public edit').click({ force: true });
		await level('Private').focus();
		await page.keyboard.press('ArrowDown');
		expect((await shakes(page)).slice(before)).toEqual(['transform', 'transform', 'transform']);
		await expect(level('Private')).toBeChecked();
		expect(requests).not.toContain(`PUT /v1/pages/${note.id}/links/public`);
		// At its widest the shake neither scrolls the window nor leaves it.
		const roomy = await dialog.evaluate((element) => {
			const save = element.querySelector('.save')!;
			(element.querySelector('input[value="view"]') as HTMLInputElement).click();
			const body = element.querySelector('.modal-body')!;
			const [shake] = save.getAnimations();
			shake!.pause();
			return [0.2, 0.4, 0.6, 0.8].every((part) => {
				shake!.currentTime = part * 320;
				return body.scrollWidth <= body.clientWidth;
			});
		});
		expect(roomy).toBe(true);

		await save.click();
		await expect(dialog.getByText('Address saved')).toBeVisible();
		await expect(level('Public view')).toHaveAttribute('aria-disabled', 'false');
		await expect(save).toBeDisabled();
		await dialog.getByRole('button', { name: 'Done' }).click();
	}
});

test('with reduced motion, Save blinks instead of shaking', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await watchShakes(page);
	await seedAccount(page, true);
	await mockOwner(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	await shareView(dialog, 'General access');
	await expect(dialog.locator('#page-link-slug')).toHaveValue('trip-plans');
	await dialog.getByText('Public edit', { exact: true }).click({ force: true });
	expect(await shakes(page)).toEqual(['opacity']);
});

test('only General access copies the page address, and only once the page is public', async ({
	page
}) => {
	await seedAccount(page, true);
	await mockOwner(page);
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	const anyCopy = dialog.getByRole('button', { name: /^Copy/ });
	await expect(anyCopy).toHaveCount(0);
	await shareView(dialog, 'General access');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog.getByText('Address saved')).toBeVisible();
	// A private page opens for nobody by its address, so there is nothing to hand out yet.
	await expect(anyCopy).toHaveCount(0);
	await dialog.getByRole('radio', { name: 'Public view', exact: true }).check();
	await dialog.getByRole('button', { name: 'Copy address', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toMatch(/\/account\/trip-plans$/);
	// While another address is being typed, there is no telling which one would be copied.
	await dialog.locator('#page-link-slug').fill('other-plans');
	await expect(dialog.getByRole('button', { name: /^(Copy|Copied)/ })).toHaveCount(0);
	await backToShare(dialog);
	await expect(anyCopy).toHaveCount(0);
});

/** Makes the open page public at /account/trip-plans, as its owner. */
async function publishNote(page: Page) {
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	await shareView(dialog, 'General access');
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await dialog.getByRole('radio', { name: 'Public view', exact: true }).check();
	await expect(dialog.getByRole('radio', { name: 'Public view', exact: true })).toBeChecked();
	await dialog.getByRole('button', { name: 'Done' }).click();
	await expect(page).toHaveURL(/\/account\/trip-plans$/);
}

/** Fails as soon as the page says anything about a shared page, even for a moment. */
async function watchForLinkNotices(page: Page) {
	await page.addInitScript(() => {
		const seen: string[] = [];
		(window as unknown as { linkNotices: string[] }).linkNotices = seen;
		new MutationObserver(() => {
			const text = document.querySelector('.page-link-status')?.textContent?.trim();
			if (text && seen.at(-1) !== text) seen.push(text);
		}).observe(document, { childList: true, subtree: true, characterData: true });
	});
}
const linkNotices = (page: Page) =>
	page.evaluate(() => (window as unknown as { linkNotices: string[] }).linkNotices);

const ownPages = async (page: Page) =>
	(await readStored(page)).map(({ id, scope, access, text }) => ({ id, scope, access, text }));

// The tab shows a public page's address, so a reload starts at that address. The app took it
// for a link someone sent, looked it up and said "This page is already in your workspace."
test('reloading your own public page opens it as your page, with no notice and no copy', async ({
	page
}) => {
	await seedAccount(page, true);
	const { requests } = await mockOwner(page);
	await publishNote(page);
	const before = await ownPages(page);
	expect(before).toEqual([
		{ id: note.id, scope: account.userId, access: 'owner', text: note.content }
	]);

	await watchForLinkNotices(page);
	requests.length = 0;
	await page.reload();
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(note.content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	// Its address has been read again by now, which is the last step of opening it.
	await expect.poll(() => requests).toContain(`GET /v1/pages/${note.id}/slug`);
	await expect(page).toHaveURL(/\/account\/trip-plans$/);
	expect(await linkNotices(page)).toEqual([]);
	expect(requests).not.toContain('GET /v1/links/resolve');
	expect(await ownPages(page)).toEqual(before);

	// The address belongs to that page alone: another page drops it, and a reload stays there.
	// (This fake server knows one page and refuses others, so the new page isn't sent to it.)
	await page.route(
		(url) => /\/v1\/pages\/[^/]+\/doc$/.test(url.pathname) && !url.pathname.includes(note.id),
		(route) => route.abort('internetdisconnected')
	);
	await openPages(page);
	await page.getByRole('button', { name: 'New page' }).click();
	await expect(page).toHaveURL(/\/$/);
	await editor.click();
	await page.keyboard.type('Another page');
	await expect.poll(async () => (await ownPages(page)).length).toBe(2);
	await page.reload();
	await expect(editor).toHaveText('Another page', { timeout: 20000 });
	expect(await linkNotices(page)).toEqual([]);
});

test('your own public page reloads from the device while offline', async ({ page }) => {
	await seedAccount(page, true);
	const { requests } = await mockOwner(page);
	await publishNote(page);
	await watchForLinkNotices(page);
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
	});
	requests.length = 0;
	await page.reload();
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toHaveText(note.content, { timeout: 20000 });
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	await page.waitForTimeout(500);
	expect(await linkNotices(page)).toEqual([]);
	expect(requests).not.toContain('GET /v1/links/resolve');
	await expect(page).toHaveURL(/\/account\/trip-plans$/);
});

test('an address this browser has not shown yet still opens your own page quietly', async ({
	page
}) => {
	await seedAccount(page, true);
	const { requests } = await mockOwner(page);
	await publishNote(page);
	await page.evaluate(() => localStorage.removeItem('blank:page-addresses:share-account'));
	await watchForLinkNotices(page);
	requests.length = 0;
	await page.goto('/account/trip-plans');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	await expect.poll(() => requests).toContain(`GET /v1/pages/${note.id}/slug`);
	expect(requests).toContain('GET /v1/links/resolve');
	expect(await linkNotices(page)).not.toContain('This page is already in your workspace.');
	await expect(page.locator('.page-link-status')).toHaveCount(0);
	await expect(page).toHaveURL(/\/account\/trip-plans$/);
	expect(await ownPages(page)).toEqual([
		{ id: note.id, scope: account.userId, access: 'owner', text: note.content }
	]);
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
	await shareView(dialog, 'Invite people');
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
	await shareView(dialog, 'Invite people');
	await dialog.getByLabel('Email', { exact: true }).fill('friend@example.com');
	await dialog.getByLabel('Email', { exact: true }).press(',');
	await dialog.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Can view: friend@example.com' })).toBeVisible();
	const write = requests.findIndex((request) => /^POST \/v1\/pages\/[^/]+\/doc$/.test(request));
	const grant = requests.findIndex((request) => /PUT .*\/shares$/.test(request));
	expect(write).toBeGreaterThanOrEqual(0);
	expect(grant).toBeGreaterThan(write);
	expect(grants).toEqual([{ email: 'friend@example.com', role: 'view' }]);
});

test('opening sharing on an unpublished page saves nothing until the owner saves a URL', async ({
	page
}) => {
	await seedAccount(page, false);
	const { requests } = await mockOwner(page, { published: false });
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	const blankDialog = await openShare(page);
	await shareView(blankDialog, 'General access');
	await expect(blankDialog.locator('#page-link-slug')).toBeEnabled();
	await page.waitForTimeout(1000);
	const created = () => requests.some((request) => /^POST \/v1\/pages\/[^/]+\/doc$/.test(request));
	expect(created()).toBe(false);
	expect(requests.some((request) => /\/(slug|links)$/.test(request))).toBe(false);
	await blankDialog.getByRole('button', { name: 'Done' }).click();
	await expect(blankDialog).toHaveCount(0);
	expect(created()).toBe(false);

	await editor.click();
	await page.keyboard.type('Trip plans');
	const dialog = await openShare(page);
	await shareView(dialog, 'General access');
	await expect(dialog.locator('#page-link-slug')).toHaveValue('trip-plans');
	await expect(dialog.getByText('Set a username in Profile', { exact: false })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(dialog.getByText('Address saved')).toBeVisible();
	const write = requests.findIndex((request) => /^POST \/v1\/pages\/[^/]+\/doc$/.test(request));
	const save = requests.findIndex((request) => /^PUT \/v1\/pages\/[^/]+\/slug$/.test(request));
	expect(write).toBeGreaterThanOrEqual(0);
	expect(save).toBeGreaterThan(write);
	await backToShare(dialog);
	await shareView(dialog, 'Unlisted links');
	await expect(dialog.getByRole('button', { name: 'Create & copy link' })).toBeEnabled();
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
	await shareView(dialog, 'Invite people');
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

test('invitation link opens Login offline and opens the authorized page after email verification', async ({
	page
}) => {
	const recipient = { ...account, userId: 'invitee', email: 'invitee@example.com' };
	let verified = false;
	const authPosts: string[] = [];
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
	});
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const request = route.request();
		const { pathname } = new URL(request.url());
		if (pathname === '/v1/auth/session' || pathname === '/v1/auth/accounts') {
			return route.fulfill({
				json: { activeSession: verified ? recipient : null, sessions: verified ? [recipient] : [] }
			});
		}
		if (pathname === '/v1/auth/login') {
			authPosts.push(pathname);
			expect(request.postDataJSON()).toEqual({ email: recipient.email });
			return route.fulfill({ json: { sent: true } });
		}
		if (pathname === '/v1/auth/verify') {
			authPosts.push(pathname);
			expect(request.postDataJSON()).toEqual({ email: recipient.email, token: '12345678' });
			verified = true;
			return route.fulfill({ json: { activeSession: recipient, sessions: [recipient] } });
		}
		if (pathname === '/v1/pages/feed') return route.fulfill({ json: { cursor: '1', pages: [] } });
		if (pathname === '/v1/pages/shared') {
			return route.fulfill({
				json: {
					pages: verified
						? [
								{
									id: note.id,
									title: note.title,
									role: 'view',
									created_at: note.created_at,
									updated_at: note.updated_at,
									head_seq: '1'
								}
							]
						: []
				}
			});
		}
		if (verified && pathname === '/v1/pages/docs') {
			return route.fulfill({
				json: batchAnswer(request.postDataJSON(), (id) =>
					id === note.id
						? { role: 'view', head_seq: '1', snapshot: b64(noteUpdate), updates: [] }
						: null
				)
			});
		}
		if (verified && pathname === `/v1/pages/${note.id}/doc`) {
			return route.fulfill({
				json: {
					page_id: note.id,
					role: 'view',
					head_seq: '1',
					snapshot: b64(noteUpdate),
					updates: []
				}
			});
		}
		return route.fulfill({ status: 404, json: { error: 'Not found' } });
	});
	await page.goto(`/?invite=${note.id}&keep=1`);
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	await expect(editor).not.toHaveText(note.content);
	const invitation = page.getByRole('region', { name: 'Page invitation' });
	await expect(invitation).toContainText("You're offline");
	await invitation.getByRole('button', { name: 'Login' }).click();
	const login = page.getByRole('dialog', { name: 'Login' });
	await login.getByLabel('Email', { exact: true }).fill(recipient.email);
	await login.getByRole('button', { name: 'Send Email' }).click();
	await expect(login).toContainText(/offline/i);
	await expect(login.getByLabel('Email', { exact: true })).toHaveValue(recipient.email);
	expect(authPosts).toEqual([]);
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
		window.dispatchEvent(new Event('online'));
	});
	await login.getByRole('button', { name: 'Send Email' }).click();
	await login.getByLabel('8-digit verification code').fill('12345678');
	await expect(editor).toHaveText(note.content);
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await expect(invitation).toHaveCount(0);
	await expect(page).toHaveURL(/\/\?keep=1$/);
	expect(authPosts).toEqual(['/v1/auth/login', '/v1/auth/verify']);
});

test('forwarding the link does not open a page for an unrelated signed-in account', async ({
	page
}) => {
	await seedAccount(page, false);
	await mockOwner(page, { published: false });
	await page.goto(`/?invite=${note.id}`);
	const invitation = page.getByRole('region', { name: 'Page invitation' });
	await expect(invitation).toContainText("This page isn't available to this account.");
	await expect(invitation.getByRole('button', { name: 'Switch account' })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).not.toHaveText(note.content);
	await invitation.getByRole('button', { name: 'Dismiss' }).click();
	await expect(invitation).toHaveCount(0);
	await expect(page).not.toHaveURL(/invite=/);
});

test('recipient can read, gains edit access, and loses the cached page after revocation', async ({
	context
}) => {
	const server = new FakeServer();
	server.register(accountA);
	server.addPage(accountA, note.id, note.content, note.title);
	server.share(note.id, accountB, 'view');
	await server.attach(context, [accountB]);
	await rememberSignIn(context, accountB);
	const page = await context.newPage();
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	const sync = () => page.keyboard.press('Control+Shift+s');
	await expect(async () => {
		await openPages(page);
		// A page shared with you is listed under Shared with me (issue #52).
		await page
			.getByRole('button', { name: /^Shared with me/ })
			.click({ timeout: 1000 })
			.catch(() => {});
		await page.getByRole('button', { name: /Trip plans.*View only/ }).click({ timeout: 1000 });
	}).toPass({ timeout: 20000 });
	await expect(editor).toHaveText(note.content);
	await expect(editor).toHaveAttribute('aria-readonly', 'true');
	await editor.press('End');
	await editor.press('Enter');
	await page.keyboard.type('not allowed');
	await expect(editor).toHaveText(note.content);
	expect(server.text(note.id)).toBe(note.content);

	server.share(note.id, accountB, 'edit');
	await sync();
	await expect(editor).toHaveAttribute('aria-readonly', 'false');
	await editor.fill('Edited ferry plans');
	await expect.poll(() => server.text(note.id)).toBe('Edited ferry plans');

	server.unshare(note.id, accountB);
	await sync();
	await expect(editor).not.toHaveText('Edited ferry plans');
	await openPages(page);
	await expect(page.getByRole('button', { name: /Trip plans/ })).toHaveCount(0);
	expect(server.text(note.id)).toBe('Edited ferry plans');
});

// TEMP-REVIEW-START: pictures for the pull request, removed before it is ready.
for (const theme of ['light', 'dark']) {
	for (const [size, width, height] of [
		['desktop', 1280, 720],
		['phone', 390, 760]
	] as const) {
		test(`review pictures ${theme} ${size}`, async ({ page }, testInfo) => {
			await page.setViewportSize({ width, height });
			await seedAccount(page, true);
			await mockOwner(page);
			const shoot = async (
				name: string,
				clip?: { x: number; y: number; width: number; height: number }
			) =>
				page.screenshot({
					path: testInfo.outputPath(`review-${name}-${theme}-${size}.jpg`),
					type: 'jpeg',
					quality: 85,
					...(clip ? { clip } : {})
				});
			await page.goto('/');
			await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(
				note.content,
				{
					timeout: 20000
				}
			);
			await page.evaluate((next) => (document.body.dataset.theme = next), theme);
			const dialog = await openShare(page);
			await shareView(dialog, 'General access');
			const field = dialog.locator('#page-link-slug');
			await expect(field).toHaveValue('trip-plans');
			await field.fill('spring-trip');
			await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
			await page.waitForTimeout(500);
			await shoot('1-unsaved');
			const box = (await dialog.boundingBox())!;
			const row = (await dialog.getByText('Public edit', { exact: true }).boundingBox())!;
			await page.mouse.click(row.x + 20, row.y + 8);
			await dialog.evaluate((element) => {
				(element.querySelector('input[value="edit"]') as HTMLInputElement).click();
				for (const shake of element.querySelector('.save')!.getAnimations()) shake.pause();
			});
			for (let frame = 0; frame <= 16; frame += 1) {
				await dialog.evaluate((element, time) => {
					for (const shake of element.querySelector('.save')!.getAnimations())
						shake.currentTime = Math.min(time, 319);
				}, frame * 20);
				await shoot(`frame-${String(frame).padStart(2, '0')}`, box);
			}
			await dialog.evaluate((element) => {
				for (const shake of element.querySelector('.save')!.getAnimations()) shake.finish();
			});
			await dialog.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(dialog.getByText('Address saved')).toBeVisible();
			await dialog.getByRole('radio', { name: 'Public edit', exact: true }).click();
			await expect(dialog.getByRole('radio', { name: 'Public edit', exact: true })).toBeChecked();
			await page.waitForTimeout(400);
			await shoot('2-public-edit-applied');
		});
	}
}
// TEMP-REVIEW-END
