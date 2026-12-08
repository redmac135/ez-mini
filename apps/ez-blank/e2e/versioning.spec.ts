import { expect, test } from 'playwright/test';

const timestamp = '2099-01-01T00:00:00.000Z';
const account = {
	sessionId: 'session-a',
	userId: 'user-a',
	email: 'a@example.test',
	username: 'A',
	createdAt: 1,
	lastUsedAt: 2,
	active: true
};

test('an unsupported client reports Update required and keeps local edits', async ({ page }) => {
	await page.addInitScript(
		async ({ timestamp }) => {
			// Seed once; a reload must read what the app saved, not this baseline.
			if (sessionStorage.getItem('versioning-seeded')) return;
			sessionStorage.setItem('versioning-seeded', '1');
			await new Promise<void>((resolve, reject) => {
				const request = indexedDB.open('blank', 1);
				request.onupgradeneeded = () => {
					const pages = request.result.createObjectStore('pages', { keyPath: ['userId', 'id'] });
					pages.createIndex('userId', 'userId');
					pages.createIndex('updatedAt', ['userId', 'updatedAt']);
					const settings = request.result.createObjectStore('settings', {
						keyPath: ['userId', 'key']
					});
					settings.createIndex('userId', 'userId');
				};
				request.onerror = () => reject(request.error);
				request.onsuccess = () => {
					const tx = request.result.transaction('pages', 'readwrite');
					tx.objectStore('pages').put({
						id: 'page-a',
						userId: 'user-a',
						title: 'baseline',
						content: 'baseline',
						selectionStart: 0,
						selectionEnd: 0,
						createdAt: timestamp,
						updatedAt: timestamp,
						deletedAt: null,
						lastSyncedAt: timestamp,
						lastKnownRemoteUpdatedAt: timestamp,
						lastKnownRemoteDeletedAt: null,
						serverRevision: 1,
						editGeneration: 0,
						syncStatus: 'synced',
						isEphemeral: false
					});
					tx.oncomplete = () => {
						request.result.close();
						resolve();
					};
					tx.onerror = () => reject(tx.error);
				};
			});
		},
		{ timestamp }
	);

	const syncHeaders: Array<Record<string, string>> = [];
	let pageWrites = 0;
	await page.route('http://localhost:1350/v1/**', async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname.endsWith('/auth/session') || url.pathname.endsWith('/auth/accounts')) {
			await route.fulfill({ json: { activeSession: account, sessions: [account] } });
		} else if (url.pathname.startsWith('/v1/pages')) {
			if (route.request().method() === 'POST') pageWrites++;
			syncHeaders.push(await route.request().allHeaders());
			await route.fulfill({
				status: 426,
				json: {
					error:
						'This version of the app can no longer sync. Reload the app to update. Your edits remain saved on this device.',
					code: 'client_unsupported',
					minimumSyncProtocol: 3,
					latestClient: '9.0.0'
				}
			});
		} else {
			await route.fulfill({ json: null });
		}
	});

	await page.goto('/');
	const editor = page.getByRole('textbox', { name: 'Markdown editor' });
	await expect(editor).toContainText('baseline');
	await editor.fill('edited while unsupported');

	await page.getByRole('button', { name: 'Open editor settings' }).click();
	await expect(page.getByRole('button', { name: 'Update required' })).toBeVisible();
	await expect(page.getByText('Reload the app to update. Your edits remain saved')).toBeVisible();
	expect(pageWrites).toBe(0);

	expect(syncHeaders.length).toBeGreaterThan(0);
	expect(syncHeaders[0]!['x-ez-client']).toMatch(/^blank@\d+\.\d+\.\d+$/);
	expect(syncHeaders[0]!['x-ez-sync-protocol']).toMatch(/^\d+$/);

	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toContainText(
		'edited while unsupported'
	);
});
