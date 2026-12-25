import { expect, test, type Page } from 'playwright/test';

// TEMPORARY: pictures for review. Removed before merge.

async function start(page: Page, scheme: string) {
	await page.clock.setFixedTime(new Date('2026-12-24T17:35:00-05:00'));
	await page.goto('http://127.0.0.1:1353/');
	await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), scheme);
	await page.reload();
	await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
	await expect
		.poll(() =>
			page.evaluate(async () =>
				(await indexedDB.databases()).some((database) => database.name === 'journey')
			)
		)
		.toBe(true);
}

async function write(page: Page, text: string) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	await expect(page.locator('.entry-editor')).toBeVisible();
	await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
	await expect(page.getByRole('button', { name: /^Place: Toronto/ })).toBeVisible();
	await page.getByRole('textbox', { name: 'Markdown editor' }).click();
	await page.getByRole('textbox', { name: 'Markdown editor' }).pressSequentially(text);
}

async function save(page: Page) {
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
}

for (const [size, use] of [
	['desktop', { viewport: { width: 1000, height: 440 } }],
	['phone', { viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true }]
] as const) {
	test.describe(size, () => {
		test.use({ ...use, deviceScaleFactor: 2, timezoneId: 'America/Toronto', locale: 'en-CA' });
		for (const scheme of ['light', 'dark']) {
			test(`review ${scheme}`, async ({ page, context }) => {
				const print = async (name: string) => {
					await page.waitForTimeout(400);
					const data = (await page.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
					for (let i = 0; i * 4000 < data.length; i += 1)
						console.log(
							`PIC ${size}-${scheme}-${name}.jpg ${i} ${data.slice(i * 4000, (i + 1) * 4000)}`
						);
				};
				await context.grantPermissions(['geolocation']);
				await context.setGeolocation({ latitude: 43.6475, longitude: -79.4135 });
				await start(page, scheme);
				await write(page, 'Wrapped the last gift.');
				await print('1-now');
				await save(page);
				await write(page, 'Snow all afternoon.');
				await page.getByRole('button', { name: 'Remove time' }).click();
				await page.getByRole('textbox', { name: 'Markdown editor' }).click();
				await print('2-removed');
				await save(page);
				await write(page, 'Dinner with Mom.');
				await page.getByRole('button', { name: /^For Today/ }).click();
				await page.getByRole('button', { name: 'Yesterday', exact: true }).click();
				await page.getByRole('textbox', { name: 'Markdown editor' }).click();
				await print('3-yesterday');
				await save(page);
				await print('4-timeline');
			});
		}
	});
}
