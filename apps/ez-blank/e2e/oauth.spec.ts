import { expect, test, type Page, type Route } from 'playwright/test';

const activeSession = {
	sessionId: 'session-a',
	userId: 'user-a',
	email: 'taylor@example.com',
	username: 'Taylor',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};

const identities = [
	{
		id: 'email-identity',
		provider: 'email',
		displayName: 'Taylor',
		email: 'taylor@example.com',
		createdAt: '2026-01-01T00:00:00.000Z'
	},
	{
		id: 'github-identity',
		provider: 'github',
		displayName: 'taylor-dev',
		email: 'taylor@example.com',
		createdAt: '2026-01-02T00:00:00.000Z'
	}
];

test('login dialog starts a provider sign-in redirect', async ({ page }) => {
	await mockApi(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Login' }).click();
	await page.getByRole('dialog', { name: 'Login' }).waitFor();

	await page.getByRole('button', { name: 'GitHub' }).click();

	await expect(page.getByRole('heading', { name: 'Mock provider authorization' })).toBeVisible();
	await expect(page).toHaveURL(/mock-oauth\?provider=github/);
});

test('new users can start email, GitHub, or Microsoft sign-in', async ({ page }) => {
	await mockApi(page);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Login' }).click();
	const dialog = page.getByRole('dialog', { name: 'Login' });
	await expect(dialog.getByLabel('Email')).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'GitHub' })).toBeVisible();
	await dialog.getByRole('button', { name: 'Microsoft' }).click();
	await expect(page).toHaveURL(/mock-oauth\?provider=azure/);
});

test('cold offline startup renders the editor and login stays local until reconnect', async ({
	page
}) => {
	let sessionRequests = 0;
	let accountRequests = 0;
	let oauthRequests = 0;
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	});
	await mockApi(page, async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session')) sessionRequests += 1;
		if (pathname.endsWith('/auth/accounts')) accountRequests += 1;
		if (pathname.endsWith('/auth/oauth/start')) oauthRequests += 1;
		await route.fulfill({ json: { activeSession: null, sessions: [] } });
	});
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Login' }).click();

	const login = page.getByRole('dialog', { name: 'Login' });
	await expect(login).toBeVisible();
	await expect(
		login.getByText("You're offline. Connect to the internet to continue.")
	).toBeVisible();
	await login.getByRole('button', { name: 'GitHub' }).click();
	await expect(login).toBeVisible();
	await expect(page).not.toHaveURL(/mock-oauth/);
	await expect.poll(() => [sessionRequests, accountRequests, oauthRequests]).toEqual([0, 0, 0]);
});

test('Share stays available signed out and opens the offline login prompt locally', async ({
	page
}) => {
	const requests: string[] = [];
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	});
	await mockApi(page, async (route) => {
		requests.push(route.request().url());
		await route.abort();
	});
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Share page' }).click();
	const share = page.getByRole('dialog', { name: 'Share' });
	await expect(share.getByText('Log in to share this page.')).toBeVisible();
	await share.getByRole('button', { name: 'Login' }).click();
	const login = page.getByRole('dialog', { name: 'Login' });
	await expect(login).toBeVisible();
	await expect(
		login.getByText("You're offline. Connect to the internet to continue.")
	).toBeVisible();
	expect(requests).toEqual([]);
});

test('OAuth startup failure returns to login with an app-visible message', async ({ page }) => {
	await mockApi(page, async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			await route.fulfill({ json: { activeSession: null, sessions: [] } });
			return;
		}
		if (pathname.endsWith('/auth/oauth/start')) {
			await route.fulfill({
				status: 302,
				headers: {
					// Back to the app wherever it is served, not to one fixed dev port.
					location: `${new URL(page.url()).origin}/?oauth=error&oauth_reason=provider_start_failed`
				}
			});
			return;
		}
		await route.fulfill({ json: {} });
	});
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Login' }).click();
	await page.getByRole('dialog', { name: 'Login' }).getByRole('button', { name: 'GitHub' }).click();

	const login = page.getByRole('dialog', { name: 'Login' });
	await expect(login).toBeVisible();
	await expect(
		login.getByText('Unable to start provider sign-in. Please try again.')
	).toBeVisible();
});

test('OAuth sign-in covers the anonymous context while the first account context loads', async ({
	page
}) => {
	const transitionSession = { ...activeSession, displayName: 'Taylor' };
	await mockApi(page, async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			await route.fulfill({
				json: { activeSession: transitionSession, sessions: [transitionSession] }
			});
			return;
		}
		await route.fulfill({ json: {} });
	});
	await page.route('http://localhost:1350/v1/pages**', async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 2500));
		await route.fulfill({ json: { pages: [], cursor: '0' } });
	});

	await page.goto('/?oauth=success&oauth_reason=sign-in');

	await expect(page.getByRole('dialog', { name: 'Switching account' })).toBeVisible({
		timeout: 5000
	});
	await expect(page.getByRole('status', { name: 'Loading account data' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Switching account' })).toHaveCount(0, {
		timeout: 3000
	});
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.locator('.menu-stat')).toContainText('Taylor');
	await expect(page.getByText('Signed in successfully')).toHaveCount(0);
});

test('OAuth sign-in switches to cached local account data without waiting for sync', async ({
	page
}) => {
	const transitionSession = { ...activeSession, displayName: 'Taylor' };
	await page.addInitScript(async () => {
		await new Promise<void>((resolve, reject) => {
			const request = indexedDB.open('blank', 1);
			request.onupgradeneeded = () => {
				const db = request.result;
				const pages = db.createObjectStore('pages', { keyPath: ['userId', 'id'] });
				pages.createIndex('userId', 'userId', { unique: false });
				pages.createIndex('updatedAt', ['userId', 'updatedAt'], { unique: false });
				const settings = db.createObjectStore('settings', { keyPath: ['userId', 'key'] });
				settings.createIndex('userId', 'userId', { unique: false });
			};
			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				const transaction = request.result.transaction('pages', 'readwrite');
				transaction.objectStore('pages').put({
					id: 'cached-user-page',
					userId: 'user-a',
					title: 'Cached account',
					content: 'Cached account content',
					selectionStart: 0,
					selectionEnd: 0,
					createdAt: '2026-01-01T00:00:00.000Z',
					updatedAt: '2026-01-01T00:00:00.000Z',
					deletedAt: null,
					lastSyncedAt: '2026-01-01T00:00:00.000Z',
					lastKnownRemoteUpdatedAt: '2026-01-01T00:00:00.000Z',
					lastKnownRemoteDeletedAt: null,
					syncStatus: 'synced',
					isEphemeral: false
				});
				transaction.oncomplete = () => resolve();
				transaction.onerror = () => reject(transaction.error);
			};
		});
	});
	await mockApi(page, async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			await route.fulfill({
				json: { activeSession: transitionSession, sessions: [transitionSession] }
			});
			return;
		}
		await route.fulfill({ json: {} });
	});
	let syncStarted = false;
	await page.route('http://localhost:1350/v1/pages**', async (route) => {
		syncStarted = true;
		await new Promise((resolve) => setTimeout(resolve, 2500));
		await route.fulfill({ json: { pages: [], cursor: '0' } });
	});

	await page.goto('/?oauth=success&oauth_reason=sign-in');

	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toContainText('Cached account content');
	await expect.poll(() => syncStarted).toBe(true);
	await expect(page.getByRole('dialog', { name: 'Switching account' })).toHaveCount(0);
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.locator('.menu-stat')).toContainText('Taylor');
});

test('canceling a slow OAuth context load returns to anonymous content', async ({ page }) => {
	const transitionSession = { ...activeSession, displayName: 'Taylor' };
	let authenticated = false;
	await mockApi(page, async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			await route.fulfill({
				json: authenticated
					? { activeSession: transitionSession, sessions: [transitionSession] }
					: { activeSession: null, sessions: [] }
			});
			return;
		}
		if (pathname.endsWith('/auth/anonymous')) {
			await route.fulfill({ json: { activeSession: null, sessions: [] } });
			return;
		}
		await route.fulfill({ json: {} });
	});
	await page.route('http://localhost:1350/v1/pages**', async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 2500));
		await route.fulfill({ json: { pages: [], cursor: '0' } }).catch(() => undefined);
	});

	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await editor.fill('Anonymous local content');
	await expect(editor).toHaveText('Anonymous local content');
	await page.reload();
	await expect(editor).toContainText('Anonymous local content');
	authenticated = true;
	await page.goto('/?oauth=success&oauth_reason=sign-in');
	await expect(page.getByRole('dialog', { name: 'Switching account' })).toBeVisible();
	const cancel = page.getByRole('button', { name: 'Cancel' });
	await expect(cancel).toBeVisible();
	await cancel.click();
	await expect(page.getByRole('button', { name: 'Canceling…' })).toBeDisabled();
	await expect(page.getByRole('dialog', { name: 'Switching account' })).toHaveCount(0);
	await expect(editor).toContainText('Anonymous local content');
	await page.mouse.move(20, 20);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
});

test('a failed account context load restores anonymous content and shows a toast', async ({
	page
}) => {
	const transitionSession = { ...activeSession, displayName: 'Taylor' };
	await mockApi(page, async (route) => {
		const pathname = new URL(route.request().url()).pathname;
		if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
			await route.fulfill({
				json: { activeSession: transitionSession, sessions: [transitionSession] }
			});
			return;
		}
		if (pathname.endsWith('/auth/anonymous')) {
			await route.fulfill({ json: { activeSession: null, sessions: [] } });
			return;
		}
		await route.fulfill({ json: {} });
	});
	await page.route('http://localhost:1350/v1/pages**', async (route) => {
		await route.fulfill({ status: 503, json: { message: 'Sync unavailable.' } });
	});

	await page.goto('/?oauth=success&oauth_reason=sign-in');

	await expect(page.getByText('error loading context')).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Switching account' })).toHaveCount(0);
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
});

test('cancelled OAuth linking keeps profile open and shows a retryable toast', async ({ page }) => {
	await mockApi(
		page,
		async (route) => {
			const request = route.request();
			const pathname = new URL(request.url()).pathname;
			if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
				return;
			}
			if (pathname.endsWith('/auth/identities')) {
				await route.fulfill({ json: { identities } });
				return;
			}
			await route.fulfill({ json: {} });
		},
		true
	);
	await page.goto('/?oauth=error&oauth_reason=cancelled&oauth_intent=link');

	const profile = page.getByRole('dialog', { name: 'Profile' });
	await expect(profile).toBeVisible();
	await expect(page.getByText('Failed to connect.')).toBeVisible();
	await expect(profile.getByRole('alert')).toHaveCount(0);
	const toastLayer = page.locator('.toast-stack');
	const toastZIndex = await toastLayer.evaluate((element) =>
		Number(getComputedStyle(element).zIndex)
	);
	const profileZIndex = await profile.evaluate((element) =>
		Number(getComputedStyle(element).zIndex)
	);
	expect(toastZIndex).toBeGreaterThan(profileZIndex);
	await expect(
		profile.locator('li').filter({ hasText: 'Microsoft' }).getByRole('button', { name: 'Connect' })
	).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Login' })).toHaveCount(0);
});

test('plain page refresh does not create a pending OAuth link result', async ({ page }) => {
	await mockApi(page, undefined, true);
	await page.goto('/');

	await expect(page.getByRole('dialog', { name: 'Profile' })).toHaveCount(0);
	await expect(page.getByRole('dialog', { name: 'Login' })).toHaveCount(0);
});

test('OAuth return for the current account opens an already-signed-in confirmation', async ({
	page
}) => {
	await mockApi(page, undefined, true);
	await page.goto('/?oauth=success&oauth_reason=already_signed_in');

	const accounts = page.getByRole('dialog', { name: 'Accounts' });
	await expect(accounts.getByText('Already signed into this account.')).toBeVisible();
	await expect(accounts.getByRole('button', { name: 'Taylor taylor@example.com' })).toBeVisible();
	await expect(page).not.toHaveURL(/oauth_reason/);
});

test('adding an existing account confirms it, and adding another account keeps both available', async ({
	page
}) => {
	const nextSession = {
		...activeSession,
		sessionId: 'session-b',
		userId: 'user-b',
		email: 'b@example.com',
		username: 'b@example.com',
		active: true
	};
	let currentSessions = [activeSession];
	let currentActiveSession = activeSession;
	await mockApi(
		page,
		async (route) => {
			const pathname = new URL(route.request().url()).pathname;
			if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
				await route.fulfill({
					json: { activeSession: currentActiveSession, sessions: currentSessions }
				});
				return;
			}
			if (pathname.endsWith('/auth/login')) {
				await route.fulfill({ json: { sent: true } });
				return;
			}
			if (pathname.endsWith('/auth/verify')) {
				const email = route.request().postDataJSON().email;
				if (email === activeSession.email) {
					await route.fulfill({
						json: {
							activeSession,
							sessions: [activeSession],
							alreadySignedIn: true
						}
					});
					return;
				}
				currentSessions = [{ ...activeSession, active: false }, nextSession];
				currentActiveSession = nextSession;
				await route.fulfill({
					json: {
						activeSession: nextSession,
						sessions: [{ ...activeSession, active: false }, nextSession]
					}
				});
				return;
			}
			await route.fulfill({ json: {} });
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Switch Account' }).click();
	await page
		.getByRole('dialog', { name: 'Accounts' })
		.getByRole('button', { name: 'Sign into another account' })
		.click();
	await page.getByLabel('Email').fill('taylor@example.com');
	await page.getByRole('button', { name: 'Send Email' }).click();
	await page.getByLabel('8-digit verification code').fill('12345678');
	const alreadySignedIn = page.getByRole('dialog', { name: 'Accounts' });
	await expect(alreadySignedIn.getByText('Already signed into this account.')).toBeVisible();
	await page
		.getByRole('dialog', { name: 'Accounts' })
		.getByRole('button', { name: 'Sign into another account' })
		.click();
	await page.getByLabel('Email').fill('b@example.com');
	await page.getByRole('button', { name: 'Send Email' }).click();
	await page.getByLabel('8-digit verification code').fill('12345678');

	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Switch Account' }).click();
	const accounts = page.getByRole('dialog', { name: 'Accounts' });
	await expect(accounts.getByText('taylor@example.com')).toBeVisible();
	await expect(accounts.getByText('b@example.com')).toBeVisible();
});

test('profile exports current account pages as JSON', async ({ page }) => {
	await mockApi(
		page,
		async (route) => {
			const pathname = new URL(route.request().url()).pathname;
			if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
			} else if (pathname.endsWith('/auth/identities')) {
				await route.fulfill({ json: { identities } });
			} else if (pathname.endsWith('/pages/sync')) {
				await route.fulfill({
					json: {
						pages: [
							{
								id: 'remote',
								user_id: 'user-a',
								title: 'Remote note',
								content: 'hello',
								created_at: '2026-01-01',
								updated_at: '2026-01-01',
								deleted_at: null,
								revision: 1,
								secret: 'do-not-export'
							}
						],
						cursor: '1'
					}
				});
			} else {
				await route.fulfill({ json: {} });
			}
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	const dialog = page.getByRole('dialog', { name: 'Profile' });
	if (process.env.MISTAKES_EVIDENCE_DIR) {
		const { mkdir } = await import('node:fs/promises');
		await mkdir(process.env.MISTAKES_EVIDENCE_DIR, { recursive: true });
		await page.screenshot({
			path: `${process.env.MISTAKES_EVIDENCE_DIR}/profile-auth-methods-export.png`,
			fullPage: true
		});
	}
	const downloadPromise = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Export data' }).click();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toBe('ez-blank-pages.json');
	const stream = await download.createReadStream();
	let json = '';
	for await (const chunk of stream) json += chunk.toString();
	const data = JSON.parse(json);
	expect(data.pages).toEqual(
		expect.arrayContaining([expect.objectContaining({ title: 'Remote note', content: 'hello' })])
	);
	expect(json).not.toContain('do-not-export');
	expect(json).not.toContain('user_id');
});

for (const width of [375, 1024]) {
	test(`all authentication methods keep correct actions at ${width}px`, async ({ page }) => {
		const connected = [
			...identities,
			{
				id: 'microsoft-identity',
				provider: 'azure',
				displayName: null,
				email: 'taylor@example.com',
				createdAt: null
			}
		];
		await page.setViewportSize({ width, height: 700 });
		await mockApi(
			page,
			async (route) => {
				const pathname = new URL(route.request().url()).pathname;
				if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts'))
					await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
				else if (pathname.endsWith('/auth/identities'))
					await route.fulfill({ json: { identities: connected } });
				else await route.fulfill({ json: {} });
			},
			true
		);
		await page.goto('/');
		await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
		await page.getByRole('button', { name: 'Open editor settings' }).click();
		await page.getByRole('button', { name: 'Profile' }).click();
		const profile = page.getByRole('dialog', { name: 'Profile' });
		await expect(
			profile.locator('li').filter({ hasText: 'Email' }).getByRole('button', { name: 'Change' })
		).toBeVisible();
		for (const name of ['GitHub', 'Microsoft'])
			await expect(
				profile.locator('li').filter({ hasText: name }).getByRole('button', { name: 'Disconnect' })
			).toBeVisible();
	});
}

test('email change opens immediately, preserves errors and sends confirmation links', async ({
	page
}) => {
	let calls = 0;
	await mockApi(
		page,
		async (route) => {
			const pathname = new URL(route.request().url()).pathname;
			if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts'))
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
			else if (pathname.endsWith('/auth/identities')) await route.fulfill({ json: { identities } });
			else if (pathname.endsWith('/auth/email/change')) {
				calls++;
				if (calls === 1)
					await route.fulfill({ status: 422, json: { error: 'Email address already in use' } });
				else await route.fulfill({ json: { sent: true } });
			} else await route.fulfill({ json: {} });
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	const profile = page.getByRole('dialog', { name: 'Profile' });
	await profile
		.locator('li')
		.filter({ hasText: 'Email' })
		.getByRole('button', { name: 'Change' })
		.click();
	const modal = page.getByRole('dialog', { name: 'Change email' });
	await expect(modal).toBeVisible();
	await modal.getByLabel('Email address').fill('new@example.com');
	await modal.getByRole('button', { name: 'Send confirmation' }).click();
	await expect(modal.getByRole('alert')).toHaveText('Email address already in use');
	await modal.getByRole('button', { name: 'Send confirmation' }).click();
	await expect(
		modal.getByText('Confirm the links sent to both your current and new email addresses.')
	).toBeVisible();
	await expect(profile).toBeVisible();
	await expect(page).not.toHaveURL(/auth\/oauth/);
});

test('email change remains open and explains offline state', async ({ page, context }) => {
	let changes = 0;
	await mockApi(
		page,
		async (route) => {
			const pathname = new URL(route.request().url()).pathname;
			if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts'))
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
			else if (pathname.endsWith('/auth/identities')) await route.fulfill({ json: { identities } });
			else {
				if (pathname.endsWith('/auth/email/change')) changes++;
				await route.fulfill({ json: {} });
			}
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	await context.setOffline(true);
	const profile = page.getByRole('dialog', { name: 'Profile' });
	await profile
		.locator('li')
		.filter({ hasText: 'Email' })
		.getByRole('button', { name: 'Change' })
		.click();
	const modal = page.getByRole('dialog', { name: 'Change email' });
	await modal.getByLabel('Email address').fill('new@example.com');
	await modal.getByRole('button', { name: 'Send confirmation' }).click();
	await expect(modal.getByRole('alert')).toContainText("You're offline");
	await expect(modal).toBeVisible();
	expect(changes).toBe(0);
	await context.setOffline(false);
});

test('profile can add and remove login methods', async ({ page }) => {
	let currentIdentities = [...identities];
	await mockApi(
		page,
		async (route) => {
			const request = route.request();
			const pathname = new URL(request.url()).pathname;
			if (pathname.endsWith('/auth/session')) {
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
				return;
			}
			if (pathname.endsWith('/auth/identities') && request.method() === 'GET') {
				await route.fulfill({ json: { identities: currentIdentities } });
				return;
			}
			if (pathname.endsWith('/auth/identities/github-identity') && request.method() === 'DELETE') {
				currentIdentities = [identities[0]!];
				await route.fulfill({ json: { identities: currentIdentities } });
				return;
			}
			if (pathname.endsWith('/auth/oauth/link') && request.method() === 'POST') {
				await route.fulfill({
					json: { authorizationUrl: 'http://localhost:1350/v1/mock-oauth?provider=azure' }
				});
				return;
			}
			await route.fulfill({ json: {} });
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	const dialog = page.getByRole('dialog', { name: 'Profile' });
	const loginMethods = dialog.getByRole('region', { name: 'Auth methods' });
	await expect(loginMethods.getByText('GitHub')).toBeVisible();
	await expect(loginMethods.getByText('taylor-dev')).not.toBeVisible();

	await dialog
		.locator('li')
		.filter({ hasText: 'Microsoft' })
		.getByRole('button', { name: 'Connect' })
		.click();
	await expect(page).toHaveURL(/mock-oauth\?provider=azure/);
	await expect(page.getByRole('heading', { name: 'Mock provider authorization' })).toBeVisible();

	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	const reconnectDialog = page.getByRole('dialog', { name: 'Profile' });
	await reconnectDialog
		.locator('li')
		.filter({ hasText: 'GitHub' })
		.getByRole('button', { name: 'Disconnect' })
		.click();
	await page
		.getByRole('dialog', { name: 'Disconnect GitHub?' })
		.getByRole('button', { name: 'Disconnect' })
		.click();
	await expect(
		reconnectDialog
			.locator('li')
			.filter({ hasText: 'GitHub' })
			.getByRole('button', { name: 'Connect' })
	).toBeEnabled();
	await expect(page.getByText('Login method removed')).toBeVisible();
});

test('profile display-name settings remain separate and cancel closes without saving', async ({
	page
}) => {
	let savedDisplayName = 'Taylor';
	await mockApi(
		page,
		async (route) => {
			const request = route.request();
			const pathname = new URL(request.url()).pathname;
			if (pathname.endsWith('/auth/session')) {
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
				return;
			}
			if (pathname.endsWith('/auth/identities')) {
				await route.fulfill({ json: { identities } });
				return;
			}
			if (pathname.endsWith('/auth/profile') && request.method() === 'GET') {
				await route.fulfill({ json: { displayName: savedDisplayName, customDisplayName: null } });
				return;
			}
			if (pathname.endsWith('/auth/profile') && request.method() === 'PUT') {
				savedDisplayName = request.postDataJSON().displayName.trim();
				await route.fulfill({
					json: { displayName: savedDisplayName, customDisplayName: savedDisplayName }
				});
				return;
			}
			await route.fulfill({ json: {} });
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	let dialog = page.getByRole('dialog', { name: 'Profile' });
	const displayName = dialog.getByRole('textbox', { name: 'Display name' });
	await expect(displayName).toHaveValue('Taylor');
	await displayName.fill('');
	await expect(dialog.getByRole('button', { name: 'Save display name' })).toBeDisabled();
	await displayName.fill('Taylor');
	const dialogBounds = await dialog.boundingBox();
	const inputBounds = await displayName.boundingBox();
	expect(dialogBounds).not.toBeNull();
	expect(inputBounds).not.toBeNull();
	expect(inputBounds!.x).toBeGreaterThanOrEqual(dialogBounds!.x);
	expect(inputBounds!.x + inputBounds!.width).toBeLessThanOrEqual(
		dialogBounds!.x + dialogBounds!.width
	);
	await displayName.fill('Discarded value');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).toHaveCount(0);
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await page.getByRole('button', { name: 'Profile' }).click();
	dialog = page.getByRole('dialog', { name: 'Profile' });
	const reopenedDisplayName = dialog.getByRole('textbox', { name: 'Display name' });
	await expect(reopenedDisplayName).toHaveValue('Taylor');
	await reopenedDisplayName.fill('Taylor Chen');
	await dialog.getByRole('button', { name: 'Save display name' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByText('Profile saved')).toBeVisible();
	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.locator('.menu-stat')).toContainText('Taylor Chen');
});

test('Profile claims a unique public username separately from the display name', async ({
	page
}) => {
	let savedUsername: string | null = null;
	const usernameWrites: unknown[] = [];
	await mockApi(
		page,
		async (route) => {
			const request = route.request();
			const pathname = new URL(request.url()).pathname;
			if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/accounts')) {
				await route.fulfill({ json: { activeSession, sessions: [activeSession] } });
				return;
			}
			if (pathname.endsWith('/auth/identities')) {
				await route.fulfill({ json: { identities } });
				return;
			}
			if (pathname.endsWith('/auth/profile') && request.method() === 'GET') {
				await route.fulfill({
					json: { displayName: 'Taylor Chen', customDisplayName: 'Taylor Chen' }
				});
				return;
			}
			if (pathname.endsWith('/auth/username') && request.method() === 'GET') {
				await route.fulfill({
					json: {
						username: savedUsername,
						usernameSlug: savedUsername?.toLowerCase().replaceAll(' ', '-') ?? null
					}
				});
				return;
			}
			if (pathname.endsWith('/auth/username') && request.method() === 'PUT') {
				const body = request.postDataJSON();
				usernameWrites.push(body);
				savedUsername = body.username.trim();
				await route.fulfill({ json: { username: savedUsername, usernameSlug: 'bob-marley' } });
				return;
			}
			await route.fulfill({ json: {} });
		},
		true
	);
	await page.goto('/');
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible();
	const settings = page.getByRole('button', { name: 'Open editor settings' });
	await expect(settings).toHaveAttribute('aria-expanded', 'false');
	await settings.click();
	await expect(settings).toHaveAttribute('aria-expanded', 'true');
	await page.getByRole('button', { name: 'Profile' }).click();
	const profile = page.getByRole('dialog', { name: 'Profile' });
	const displayName = profile.getByRole('textbox', { name: 'Display name' });
	const username = profile.getByRole('textbox', { name: 'Public username' });
	await expect(displayName).toHaveValue('Taylor Chen');
	await expect(username).toHaveValue('');
	await username.fill('Bob Marley');
	await profile.getByRole('button', { name: 'Claim username' }).click();
	await expect(profile.getByText('Your public URL prefix is /bob-marley/')).toBeVisible();
	await expect(displayName).toHaveValue('Taylor Chen');
	await expect(usernameWrites).toEqual([{ username: 'Bob Marley' }]);
	await profile.getByRole('button', { name: 'Done' }).click();
	await expect(profile).toHaveCount(0);
});

async function mockApi(
	page: Page,
	override?: (route: Route) => Promise<void>,
	authenticated = false
) {
	await page.route('http://localhost:1350/v1/**', async (route) => {
		if (override) {
			const pathname = new URL(route.request().url()).pathname;
			if (
				pathname.endsWith('/auth/identities') ||
				pathname.includes('/auth/identities/') ||
				pathname.endsWith('/auth/session') ||
				pathname.endsWith('/auth/accounts') ||
				pathname.endsWith('/auth/oauth/start') ||
				pathname.endsWith('/auth/oauth/link') ||
				pathname.endsWith('/auth/anonymous') ||
				pathname.endsWith('/auth/profile') ||
				pathname.endsWith('/auth/username') ||
				pathname.endsWith('/auth/email/change') ||
				pathname.endsWith('/pages/sync') ||
				pathname.endsWith('/auth/login') ||
				pathname.endsWith('/auth/verify')
			) {
				await override(route);
				return;
			}
		}
		if (
			route.request().url().endsWith('/auth/session') ||
			route.request().url().endsWith('/auth/accounts')
		) {
			await route.fulfill({
				json: {
					activeSession: authenticated ? activeSession : null,
					sessions: authenticated ? [activeSession] : []
				}
			});
			return;
		}
		if (route.request().url().includes('/auth/oauth/start?')) {
			const provider = new URL(route.request().url()).searchParams.get('provider');
			await route.fulfill({
				status: 302,
				headers: { location: `http://localhost:1350/v1/mock-oauth?provider=${provider}` }
			});
			return;
		}
		if (new URL(route.request().url()).pathname.endsWith('/pages/shared')) {
			await route.fulfill({ json: { pages: [] } });
			return;
		}
		if (new URL(route.request().url()).pathname.endsWith('/mock-oauth')) {
			await route.fulfill({
				contentType: 'text/html',
				body: '<h1>Mock provider authorization</h1>'
			});
			return;
		}
		await route.fulfill({ json: {} });
	});
}
