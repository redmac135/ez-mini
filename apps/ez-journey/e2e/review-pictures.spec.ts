import { execSync } from 'node:child_process';
import { expect, test, type Page } from 'playwright/test';

// TEMPORARY: pictures for review. Removed before merge.
test.use({ baseURL: 'http://127.0.0.1:1353', timezoneId: 'America/Toronto', locale: 'en-CA' });

async function waitForJourney(page: Page) {
	await expect(page.locator('.add-button')).toBeVisible();
	await expect(page.locator('body')).toHaveAttribute('data-theme', /^(light|dark)$/);
	await expect
		.poll(() =>
			page.evaluate(async () =>
				(await indexedDB.databases()).some((database) => database.name === 'journey')
			)
		)
		.toBe(true);
}

async function print(page: Page, name: string, selector?: string) {
	await page.waitForTimeout(450);
	const target = selector ? page.locator(selector).first() : page;
	const data = (await target.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
	for (let i = 0; i * 4000 < data.length; i += 1)
		console.log(`PIC ${name} ${i} ${data.slice(i * 4000, (i + 1) * 4000)}`);
}

async function picture(page: Page) {
	const base64 = await page.evaluate(async () => {
		const canvas = new OffscreenCanvas(1200, 900);
		const c = canvas.getContext('2d')!;
		const sky = c.createLinearGradient(0, 0, 0, 900);
		sky.addColorStop(0, '#27496d');
		sky.addColorStop(0.6, '#f2a765');
		sky.addColorStop(1, '#f7d9a8');
		c.fillStyle = sky;
		c.fillRect(0, 0, 1200, 900);
		c.fillStyle = '#fff3d6';
		c.beginPath();
		c.arc(820, 470, 70, 0, 7);
		c.fill();
		for (const [y, colour] of [
			[560, '#5b5f7a'],
			[660, '#3c4260'],
			[770, '#20263f']
		] as const) {
			c.fillStyle = colour;
			c.beginPath();
			c.moveTo(0, 900);
			for (let x = 0; x <= 1200; x += 20)
				c.lineTo(x, y + Math.sin(x / 130 + y) * 45 + Math.sin(x / 47) * 12);
			c.lineTo(1200, 900);
			c.fill();
		}
		const bytes = new Uint8Array(
			await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
		);
		let text = '';
		for (const byte of bytes) text += String.fromCharCode(byte);
		return btoa(text);
	});
	return Buffer.from(base64, 'base64');
}

async function newEntry(page: Page) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	const screen = page.locator('.entry-editor.fullscreen');
	await expect(screen).not.toHaveClass(/waiting|moving/);
	return screen.getByRole('textbox', { name: 'Markdown editor' });
}

async function pickPhoto(page: Page) {
	const chooserPromise = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Photo' }).click();
	await (
		await chooserPromise
	).setFiles({ name: 'hills.png', mimeType: 'image/png', buffer: await picture(page) });
	await expect(page.locator('.quick-preview')).toBeVisible();
}

test('format', async () => {
	const files = execSync('git ls-files "*.svelte" "*.ts" apps/ez-journey packages/ui', {
		encoding: 'utf8'
	})
		.split('\n')
		.filter((file) => /^(apps\/ez-journey|packages\/ui)\/.*\.(svelte|ts)$/.test(file));
	for (const file of files) {
		const out = execSync(`npx prettier "${file}" | diff "${file}" - || true`, { encoding: 'utf8' });
		if (out) console.log(`FORMAT ${file}\n${out}`);
	}
});

const USER = {
	sessionId: 'session-a',
	userId: 'user-a',
	email: 'sample@example.com',
	username: 'sample',
	createdAt: 1,
	lastUsedAt: 1,
	active: true
};

async function sample(page: Page, signedIn: boolean, theme: string) {
	let user: typeof USER | null = null;
	const contact = (id: string, name: string, howWeMet: string, at: string) => ({
		id,
		kind: 'contact',
		data: { firstName: name, howWeMet },
		created_at: at,
		updated_at: at,
		deleted_at: null
	});
	await page.route('**/v1/**', async (route) => {
		const path = new URL(route.request().url()).pathname;
		const json = path.endsWith('/auth/session')
			? { activeSession: user, sessions: user ? [user] : [] }
			: path.endsWith('/journey/entries')
				? route.request().method() === 'POST'
					? route.request().postDataJSON()
					: { entries: [], nextCursor: null }
				: path.endsWith('/repeat/habits')
					? [
							{ id: 'gym', title: 'Gym', archived_at: null, deleted_at: null, target_count: 1 },
							{ id: 'read', title: 'Read', archived_at: null, deleted_at: null, target_count: 1 }
						]
					: path.endsWith('/repeat/completions')
						? []
						: path.endsWith('/connect/records')
							? {
									records: [
										contact('c1', 'Sam Rivera', 'Climbing gym', '2026-12-23T21:38:00-05:00'),
										contact('c2', 'Noor Haddad', 'Book club', '2026-12-23T20:12:00-05:00')
									],
									nextCursor: null
								}
							: {};
		await route.fulfill({ json });
	});
	await page.clock.setFixedTime(new Date('2026-12-24T14:05:00-05:00'));
	await page.addInitScript((value) => {
		localStorage.setItem('ez-journey-theme', value);
		localStorage.setItem('ez-journey-auto-location', 'off');
	}, theme);
	await page.goto('/');
	await waitForJourney(page);
	await page.evaluate(
		async ({ userId, extra }) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('journey', 3);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const tx = db.transaction('entries', 'readwrite');
			const entries = [
				{
					id: 'a',
					text: 'Finally got the shelves up. They are nearly level.',
					createdAt: '2026-12-24T15:10:00.000Z'
				},
				{
					id: 'b',
					text: 'Dinner at the new noodle place. Going back for the dumplings.',
					createdAt: '2026-12-24T00:30:00.000Z',
					writtenAt: '2026-12-24T14:00:00.000Z',
					timeSet: true,
					place: 'Harbourfront'
				},
				{
					id: 'c',
					text: 'First snow. We walked home the long way.',
					createdAt: '2025-12-24T18:00:00.000Z'
				}
			];
			for (const entry of entries)
				tx.objectStore('entries').put({
					...entry,
					userId,
					updatedAt: entry.createdAt,
					deletedAt: null,
					lastSyncedAt: null,
					lastRemoteChangeAt: null
				});
			if (extra)
				tx.objectStore('entries').put({
					id: 'local',
					text: 'Saved before signing in',
					createdAt: '2026-12-22T15:10:00.000Z',
					updatedAt: '2026-12-22T15:10:00.000Z',
					userId: 'anonymous',
					deletedAt: null,
					lastSyncedAt: null,
					lastRemoteChangeAt: null
				});
			await new Promise((resolve) => (tx.oncomplete = resolve));
			db.close();
		},
		{ userId: signedIn ? 'user-a' : 'anonymous', extra: signedIn }
	);
	if (signedIn) user = USER;
	await page.reload();
	await waitForJourney(page);
}

test.describe('cuts on a phone', () => {
	test.use({
		viewport: { width: 390, height: 700 },
		hasTouch: true,
		isMobile: true,
		deviceScaleFactor: 2
	});

	test('signed in', async ({ page }) => {
		await sample(page, true, 'dark');
		await expect(page.getByRole('dialog')).toContainText('Add local entries');
		await print(page, 'cut-import');
		await page.getByRole('button', { name: 'No', exact: true }).click();
		await expect(page.locator('.log-row')).toHaveCount(2);
		await print(page, 'cut-timeline');
	});

	test('signed out', async ({ page }) => {
		await sample(page, false, 'dark');
		await page.getByRole('button', { name: 'Open app menu' }).click();
		await page.getByRole('menuitem', { name: 'Settings' }).click();
		await print(page, 'cut-settings');
		await page.reload();
		await waitForJourney(page);
		await newEntry(page);
		await page.getByRole('button', { name: /^Time/ }).click();
		await print(page, 'cut-time');
		await page.reload();
		await waitForJourney(page);
		await pickPhoto(page);
		await print(page, 'cut-photo');
	});
});

test.describe('cuts on a computer', () => {
	test.use({ viewport: { width: 1400, height: 640 }, deviceScaleFactor: 2 });

	test('today', async ({ page }) => {
		await sample(page, true, 'light');
		await page.getByRole('button', { name: 'No', exact: true }).click();
		await expect(page.locator('.side-today .memory')).toBeVisible();
		await print(page, 'cut-today');
	});
});
