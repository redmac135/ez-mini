import { execSync } from 'node:child_process';
import { expect, test, type Page } from 'playwright/test';

// TEMPORARY: pictures for review. Removed before merge.
test.use({ baseURL: 'http://127.0.0.1:1353', timezoneId: 'America/Toronto', locale: 'en-CA' });

async function waitForJourney(page: Page) {
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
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

const TEXT = [
	'# A slow morning',
	'',
	'Walked down to the lake before anyone else was up. The water was flat and the light came in low.',
	'',
	'Had coffee on the bench and wrote down what I want from next year. Most of it was smaller than I expected.',
	'',
	'On the way back I ran into an old friend, and we ended up talking for an hour about nothing much.'
];

async function type(page: Page, lines: string[]) {
	for (const [index, line] of lines.entries()) {
		if (index) await page.keyboard.press('Enter');
		await page.keyboard.insertText(line);
	}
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

for (const [name, width, height, theme, touch] of [
	['phone', 390, 700, 'dark', true],
	['desktop', 1100, 640, 'light', false]
] as const) {
	test.describe(name, () => {
		test.use({
			viewport: { width, height },
			hasTouch: touch,
			isMobile: touch,
			deviceScaleFactor: touch ? 2 : 1
		});

		test.beforeEach(async ({ page }) => {
			await page.clock.setFixedTime(new Date('2026-12-24T14:05:00-05:00'));
			await page.addInitScript((value) => {
				localStorage.setItem('ez-journey-theme', value);
				localStorage.setItem('ez-journey-auto-location', 'off');
			}, theme);
			await page.goto('/');
			await waitForJourney(page);
		});

		test('built', async ({ page }) => {
			await newEntry(page);
			await page.getByRole('button', { name: /^For Today/ }).click();
			await page
				.getByRole('dialog', { name: 'Pick the day' })
				.getByRole('button', { name: 'Yesterday' })
				.click();
			await page.locator('.entry-editor .editable').click();
			await type(page, TEXT);
			await page.locator('.entry-scroll').evaluate((element) => (element.scrollTop = 0));
			await print(page, `${name}-writer`);
			await page.getByRole('button', { name: 'Close new entry' }).click();
			await print(page, `${name}-discard`);
			await page.getByRole('button', { name: 'Cancel' }).click();
			await page.getByRole('button', { name: 'Place', exact: true }).click();
			await print(page, `${name}-place`);
			await page.keyboard.press('Escape');
			if (!touch) {
				await page.setViewportSize({ width, height: 420 });
				await page
					.locator('.entry-scroll')
					.evaluate((element) => (element.scrollTop = element.scrollHeight));
				await print(page, `${name}-typing`);
			}
			if (touch) {
				// What a phone's keyboard leaves.
				await page.setViewportSize({ width, height: 400 });
				await page
					.locator('.entry-scroll')
					.evaluate((element) => (element.scrollTop = element.scrollHeight - 440));
				await print(page, `${name}-typing`);
			}
		});

		test('photo', async ({ page }) => {
			await pickPhoto(page);
			await page.getByRole('button', { name: /^For Today/ }).click();
			await page
				.getByRole('dialog', { name: 'Pick the day' })
				.getByRole('button', { name: 'Yesterday' })
				.click();
			await print(page, `${name}-photo`);
			await page.locator('.modal h2').evaluate((element) => element.remove());
			await print(page, `${name}-photo-idea`);
		});

		test('slide', async ({ page }) => {
			await page.evaluate(() =>
				Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } })
			);
			const add = (await page.getByRole('button', { name: 'Add', exact: true }).boundingBox())!;
			await page.mouse.move(add.x + 40, add.y + 20);
			await page.mouse.down();
			const item = (await page.getByRole('menuitem', { name: 'Photo' }).boundingBox())!;
			await page.mouse.move(item.x + 60, item.y + 20, { steps: 4 });
			await page.mouse.up();
			await print(page, `${name}-slide`);
		});
	});
}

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
		data: { name, firstName: name, howWeMet },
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

test.describe('ideas on a phone', () => {
	test.use({
		viewport: { width: 390, height: 700 },
		hasTouch: true,
		isMobile: true,
		deviceScaleFactor: 2
	});

	test('signed in', async ({ page }) => {
		await sample(page, true, 'dark');
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Add local entries');
		await print(page, 'idea-import-before');
		await dialog.evaluate((element) => {
			element.querySelector('h2')!.textContent = 'Add local entries?';
			element.querySelector('p')!.textContent = 'These were written on this device.';
			element.querySelector('button.primary')!.textContent = 'Add';
		});
		await print(page, 'idea-import-after');
		await page.reload();
		await waitForJourney(page);
		await page.getByRole('button', { name: 'No', exact: true }).click();
		await expect(page.locator('.log-row')).toHaveCount(2);
		await print(page, 'idea-timeline-before');
		await page.evaluate(() => {
			for (const row of document.querySelectorAll('.log-row[data-log-kind="person"]')) {
				const detail = row.querySelector('.log-detail')!;
				const [name, met] = detail.textContent!.replace(/^\s*·\s*/, '').split(' · ');
				row.querySelector('strong')!.textContent = name;
				detail.textContent = ` · ${met}`;
			}
			for (const time of document.querySelectorAll('.entry-time'))
				time.textContent = time.textContent!.replace(/ · written \w+\.? \d+/, '');
		});
		await print(page, 'idea-timeline-after');
	});

	test('signed out', async ({ page }) => {
		await sample(page, false, 'dark');
		await page.getByRole('button', { name: 'Open app menu' }).click();
		await page.getByRole('menuitem', { name: 'Settings' }).click();
		await print(page, 'idea-settings-before');
		await page.locator('.modal').evaluate((element) => {
			for (const part of element.querySelectorAll('h3, h3 ~ .sources-row, h3 ~ .sources-note'))
				(part as HTMLElement).style.display = 'none';
		});
		await print(page, 'idea-settings-after');
		await page.reload();
		await waitForJourney(page);

		await page.getByRole('button', { name: 'Open calendar' }).click();
		await page.getByRole('button', { name: '2026-12-20', exact: true }).click();
		await expect(page.locator('.day-empty')).toBeVisible();
		await print(page, 'idea-empty-before');
		await page.locator('.day-empty').evaluate((element) => {
			element.querySelector('span')!.remove();
			Object.assign((element as HTMLElement).style, { border: '0', padding: '0' });
		});
		await print(page, 'idea-empty-after');
		await page.reload();
		await waitForJourney(page);

		await newEntry(page);
		await page.getByRole('button', { name: 'Time', exact: true }).click();
		await print(page, 'idea-time-before');
		await page.locator('.time-field span').evaluate((element) => element.remove());
		await print(page, 'idea-time-after');
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Place', exact: true }).click();
		await print(page, 'idea-place-before');
		await page.locator('.picker').evaluate((element) => {
			const header = element.querySelector('header')!;
			header.querySelector('h2')!.replaceWith(element.querySelector('form')!);
			header.querySelector('form')!.style.flex = '1';
			header.style.gap = '8px';
		});
		await print(page, 'idea-place-after');
	});
});

test.describe('ideas on a computer', () => {
	test.use({ viewport: { width: 1400, height: 640 } });

	test('today', async ({ page }) => {
		await sample(page, true, 'light');
		await page.getByRole('button', { name: 'No', exact: true }).click();
		await expect(page.locator('.side-today .memory')).toBeVisible();
		await print(page, 'idea-today-before');
		await page
			.locator('.side-today .memory-when')
			.evaluate((element) => (element.textContent = '1 year ago'));
		await print(page, 'idea-today-after');
	});
});
