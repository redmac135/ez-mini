// TEMPORARY: pictures for review, printed to the job log. Removed before this is ready.
import { execSync } from 'node:child_process';
import { expect, test, type Page } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1353', timezoneId: 'America/Toronto' });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const ENTRIES = [
	{
		id: '00000000-0000-4000-8000-000000000001',
		text: 'Coffee by the lake before anyone else was up. The water was completely flat and I stayed longer than I meant to.',
		createdAt: at(1),
		place: 'Toronto'
	},
	{
		id: '00000000-0000-4000-8000-000000000002',
		text: '# Second try at the bread\n\nMore water this time, and a longer rest. *Much* better.',
		createdAt: at(2)
	},
	{
		id: '00000000-0000-4000-8000-000000000003',
		text: 'Called Mom. She is planting tomatoes again.',
		createdAt: at(26)
	},
	{
		id: '00000000-0000-4000-8000-000000000004',
		text: 'Long walk home, no headphones. Counted four dogs and one very confident cat.',
		createdAt: at(30)
	}
];
const LONG = Array.from(
	{ length: 9 },
	(_, n) => `Part ${n + 1}: the long way round, past the old station and the bakery, then home.`
).join('\n\n');

async function picture(page: Page, name: string) {
	await page.waitForTimeout(600);
	const shot = await page.screenshot({ type: 'jpeg', quality: 82 });
	console.log(`PIC ${name} ${shot.toString('base64')}`);
}

async function begin(page: Page, theme: 'light' | 'dark') {
	await page.goto('/');
	await expect(page.locator('.add-button')).toBeVisible();
	await expect(page.locator('body')).toHaveAttribute('data-theme', /light|dark/);
	await page.waitForTimeout(500);
	await page.evaluate(
		async ({ entries, theme }) => {
			localStorage.setItem('ez-journey-theme', theme);
			localStorage.setItem('ez-journey-auto-location', 'off');
			const db = await new Promise<IDBDatabase>((resolve) => {
				const request = indexedDB.open('journey', 3);
				request.onsuccess = () => resolve(request.result);
			});
			const tx = db.transaction('entries', 'readwrite');
			for (const entry of entries) {
				tx.objectStore('entries').put({
					...entry,
					userId: 'anonymous',
					updatedAt: entry.createdAt,
					deletedAt: null,
					lastSyncedAt: null
				});
			}
			await new Promise<void>((resolve) => (tx.oncomplete = () => resolve()));
			db.close();
		},
		{ entries: ENTRIES, theme }
	);
	await page.reload();
	await expect(page.locator('.entry-card')).toHaveCount(4);
}

async function newEntry(page: Page) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	return page.locator('.entry-editor').getByRole('textbox', { name: 'Markdown editor' });
}

async function swipe(page: Page) {
	const box = (await page.locator('.entry-card').first().boundingBox())!;
	const device = await page.context().newCDPSession(page);
	const y = box.y + 30;
	await device.send('Input.dispatchTouchEvent', {
		type: 'touchStart',
		touchPoints: [{ x: 90, y }]
	});
	for (let x = 100; x <= 260; x += 10) {
		await device.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
	}
	await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('format', () => {
	for (const file of execSync('git ls-files "apps/ez-journey/**/*.svelte"', { encoding: 'utf8' })
		.split('\n')
		.filter(Boolean)) {
		const diff = execSync(
			`node_modules/.bin/prettier "${file}" | diff "${file}" - | base64 -w0 || true`,
			{ encoding: 'utf8' }
		);
		if (diff) console.log(`FORMAT ${file} ${diff}`);
	}
});

for (const theme of ['light', 'dark'] as const) {
	test.describe(`phone ${theme}`, () => {
		test.use({ viewport: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

		test('timeline, entry and question', async ({ page }) => {
			await begin(page, theme);
			await picture(page, `phone-${theme}-timeline`);
			await swipe(page);
			await picture(page, `phone-${theme}-swiped`);
			await page
				.locator('.day-entries')
				.getByRole('button', { name: 'Delete journal entry' })
				.tap();
			await picture(page, `phone-${theme}-swiped-question`);
			await page.getByRole('button', { name: 'Cancel' }).tap();
			await page.locator('.entry-card').first().tap();
			await picture(page, `phone-${theme}-saved`);
			await page
				.locator('.entry-editor')
				.getByRole('button', { name: 'Delete journal entry' })
				.tap();
			await picture(page, `phone-${theme}-question`);
		});

		test('writing', async ({ page }) => {
			await page.addInitScript(() => {
				const viewport = Object.assign(new EventTarget(), {
					scale: 1,
					width: 390,
					height: 844,
					offsetTop: 0,
					offsetLeft: 0
				});
				Object.defineProperty(window, 'visualViewport', { value: viewport });
			});
			await begin(page, theme);
			const editor = await newEntry(page);
			await picture(page, `phone-${theme}-new`);
			await editor.pressSequentially('Coffee by the lake before anyone else was up.');
			await picture(page, `phone-${theme}-writing`);
			// Chromium has no keyboard to open here: a plain grey box stands in for it.
			await page.evaluate(() => {
				Object.assign(window.visualViewport!, { height: 508 });
				window.visualViewport!.dispatchEvent(new Event('resize'));
				const box = document.createElement('div');
				box.textContent = 'keyboard';
				box.style.cssText =
					'position:fixed;inset:508px 0 0;z-index:99;display:grid;place-items:center;background:#c9ccd2;color:#555;font:16px sans-serif';
				document.body.append(box);
			});
			await picture(page, `phone-${theme}-keyboard`);
			await editor.press('Control+End');
			for (const line of `\n\n${LONG}`.split('\n')) {
				if (line) await page.keyboard.insertText(line);
				await editor.press('Enter');
			}
			await page.keyboard.type('And the line being written now');
			await picture(page, `phone-${theme}-keyboard-long`);
		});
	});

	test(`desktop ${theme}`, async ({ page }) => {
		await page.setViewportSize(DESKTOP);
		await begin(page, theme);
		await picture(page, `desktop-${theme}-timeline`);
		await page.locator('.entry-card').first().click();
		await picture(page, `desktop-${theme}-saved`);
		await page
			.locator('.entry-editor')
			.getByRole('button', { name: 'Delete journal entry' })
			.click();
		await picture(page, `desktop-${theme}-question`);
		await page.getByRole('button', { name: 'Cancel' }).click();
		await page.getByRole('button', { name: 'Close journal entry' }).click();
		await expect(page.locator('.entry-editor')).toHaveCount(0);
		const editor = await newEntry(page);
		await editor.pressSequentially('Coffee by the lake before anyone else was up.');
		await picture(page, `desktop-${theme}-writing`);
	});
}
