import { expect, test, type Locator, type Page } from 'playwright/test';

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
	{
		published = true,
		failListOnce = false,
		limitLookupOnce = false,
		failInviteOnce = false,
		failSeedOnce = false
	} = {}
) {
	const requests: string[] = [];
	const grants: Share[] = [];
	const invitations: Share[] = [];
	let shares: Share[] = [];
	let pageLinks: Array<{ role: 'view' | 'edit'; created_at: string }> = [];
	const usernameSlug: string | null = 'account';
	let pageSlug: string | null = null;
	let remote = published ? note : null;
	const seededDocs = new Map<string, { head: number; revision: number }>();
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
		const docMatch = /^\/v1\/pages\/([^/]+)\/doc(\/seed)?$/.exec(path);
		if (docMatch) {
			const docPageId = docMatch[1]!;
			const state = seededDocs.get(docPageId);
			if (docMatch[2]) {
				if (failSeedOnce) {
					failSeedOnce = false;
					return route.fulfill({ status: 503, json: { error: 'Seeding is unavailable.' } });
				}
				const revision = remote?.id === docPageId ? remote.revision : 1;
				seededDocs.set(docPageId, state ?? { head: 0, revision });
				return route.fulfill({ json: { conflict: false, enabled: true, revision } });
			}
			if (method === 'POST') {
				if (!state) return route.fulfill({ status: 409, json: { error: 'Not seeded.' } });
				state.head += 1;
				return route.fulfill({ json: { seq: String(state.head), revision: state.revision } });
			}
			return route.fulfill({
				json: {
					page_id: docPageId,
					owner_id: account.userId,
					role: 'owner',
					enabled: Boolean(state),
					revision: state?.revision ?? 1,
					head_seq: String(state?.head ?? 0),
					compacted_seq: '0',
					snapshot: null,
					updates: []
				}
			});
		}
		const linkPageId = /^\/v1\/pages\/([^/]+)\/(?:links|slug)/.exec(path)?.[1] ?? note.id;
		if (path === `/v1/pages/${linkPageId}/links`) {
			if (method === 'GET') return route.fulfill({ json: { links: pageLinks } });
			if (!seededDocs.has(linkPageId)) {
				return route.fulfill({
					status: 422,
					json: { error: 'Page must be synced before creating a link.' }
				});
			}
			const { role } = request.postDataJSON();
			pageLinks = [
				...pageLinks.filter((link) => link.role !== role),
				{ role, created_at: timestamp }
			];
			return route.fulfill({
				json: { role, username_slug: usernameSlug, page_slug: pageSlug }
			});
		}
		if (
			path === `/v1/pages/${linkPageId}/links/view` ||
			path === `/v1/pages/${linkPageId}/links/edit`
		) {
			const role = path.endsWith('/view') ? 'view' : 'edit';
			if (method === 'DELETE') pageLinks = pageLinks.filter((link) => link.role !== role);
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
						json: { available: true, slug: normalized }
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
	const dialog = page.getByRole('dialog', { name: 'Share' });
	await expect(dialog).toBeVisible();
	return dialog;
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

test('owners save canonical page URLs and manage separate revocable view and edit links', async ({
	page
}) => {
	await seedAccount(page, true);
	await mockOwner(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const dialog = await openShare(page);
	const pageUrl = dialog.getByRole('textbox', { name: 'Page URL' });
	await expect(pageUrl).toHaveValue('trip-plans');
	await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
	await pageUrl.fill('Trip Plans');
	await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
	await dialog.getByRole('button', { name: 'Save URL' }).click();
	await expect(dialog.getByRole('status').filter({ hasText: 'Public URL saved' })).toContainText(
		'/account/trip-plans'
	);

	const viewRow = dialog.locator('.link-row').filter({ hasText: 'View link' });
	const editRow = dialog.locator('.link-row').filter({ hasText: 'Edit link' });
	await viewRow.getByRole('button', { name: 'Enable & copy' }).click();
	const viewUrl = dialog.getByRole('textbox', { name: 'view link' });
	await expect(viewUrl).toHaveValue(/\/account\/trip-plans$/);
	const firstViewLink = await viewUrl.inputValue();
	await editRow.getByRole('button', { name: 'Enable & copy' }).click();
	const editUrl = dialog.getByRole('textbox', { name: 'edit link' });
	await expect(editUrl).toHaveValue(/\/account\/trip-plans\?access=edit$/);
	await expect(editUrl).not.toHaveValue(firstViewLink);
	await viewRow.getByRole('button', { name: 'Copy URL' }).click();
	await expect(viewUrl).toHaveValue(firstViewLink);
	await expect(editUrl).toHaveValue(/\/account\/trip-plans\?access=edit$/);
	await viewRow.getByRole('button', { name: 'Revoke' }).click();
	await expect(viewUrl).toHaveCount(0);
	await expect(viewRow.getByText('Active')).toHaveCount(0);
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

test('opening sharing on an unpublished page saves nothing until the owner saves a URL', async ({
	page
}) => {
	await seedAccount(page, false);
	const { requests } = await mockOwner(page, { published: false });
	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toBeVisible();
	const blankDialog = await openShare(page);
	await expect(blankDialog.getByRole('textbox', { name: 'Page URL' })).toBeEnabled();
	await page.waitForTimeout(1000);
	expect(requests).not.toContain('POST /v1/pages/sync');
	expect(requests.some((request) => /\/(slug|links|doc\/seed)$/.test(request))).toBe(false);
	await blankDialog.getByRole('button', { name: 'Done' }).click();
	await expect(blankDialog).toHaveCount(0);
	expect(requests).not.toContain('POST /v1/pages/sync');

	await editor.click();
	await page.keyboard.type('Trip plans');
	const dialog = await openShare(page);
	const pageUrl = dialog.getByRole('textbox', { name: 'Page URL' });
	await expect(pageUrl).toHaveValue('trip-plans');
	await expect(dialog.getByText('Set a username in Profile', { exact: false })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Save URL' }).click();
	await expect(dialog.getByRole('status').filter({ hasText: 'Public URL saved' })).toContainText(
		'/account/trip-plans'
	);
	const write = requests.lastIndexOf('POST /v1/pages/sync');
	const save = requests.findIndex((request) => /^PUT \/v1\/pages\/[^/]+\/slug$/.test(request));
	expect(write).toBeGreaterThanOrEqual(0);
	expect(save).toBeGreaterThan(write);
	await expect(
		dialog
			.locator('.link-row')
			.filter({ hasText: 'View link' })
			.getByRole('button', { name: 'Enable & copy' })
	).toBeEnabled();
});

test('enabling a public URL seeds a synced page that has no shared document yet', async ({
	page
}) => {
	await seedAccount(page, true);
	const { requests } = await mockOwner(page, { failSeedOnce: true });
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toHaveText(note.content, {
		timeout: 20000
	});
	const seed = `POST /v1/pages/${note.id}/doc/seed`;
	await expect.poll(() => requests.includes(seed)).toBe(true);
	const dialog = await openShare(page);
	const pageUrl = dialog.getByRole('textbox', { name: 'Page URL' });
	await expect(pageUrl).toHaveValue('trip-plans');
	await dialog.getByRole('button', { name: 'Save URL' }).click();
	await expect(dialog.getByRole('status').filter({ hasText: 'Public URL saved' })).toBeVisible();
	const viewRow = dialog.locator('.link-row').filter({ hasText: 'View link' });
	await viewRow.getByRole('button', { name: 'Enable & copy' }).click();
	await expect(dialog.getByRole('textbox', { name: 'view link' })).toHaveValue(
		/\/account\/trip-plans$/
	);
	await expect(dialog.getByRole('alert')).toHaveCount(0);
	expect(requests.filter((request) => request === seed).length).toBeGreaterThan(1);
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
		if (pathname === '/v1/pages/sync') return route.fulfill({ json: { cursor: '1', pages: [] } });
		if (pathname === '/v1/pages/shared') {
			return route.fulfill({ json: { pages: verified ? [{ ...note, role: 'view' }] : [] } });
		}
		return route.fulfill({ json: {} });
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
