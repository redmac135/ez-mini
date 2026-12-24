// TEMPORARY: pictures for review. Removed before merging.
import { expect, test, type Page } from 'playwright/test';

const EDITOR = { name: 'Markdown editor' };

async function start(page: Page, scheme: string) {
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

async function open(page: Page) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	await expect(page.locator('.entry-editor')).toBeVisible();
	await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
	await expect(page.getByRole('button', { name: /^Place: Toronto/ })).toBeVisible();
}

async function save(page: Page) {
	await page.getByRole('button', { name: 'Save journal entry' }).click();
	await expect(page.locator('.entry-editor')).toHaveCount(0);
}

for (const [size, use] of [
	['desktop', { viewport: { width: 1280, height: 800 } }],
	['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]
] as const) {
	test.describe(size, () => {
		test.use({ ...use, deviceScaleFactor: 2, timezoneId: 'America/Toronto', locale: 'en-CA' });
		for (const scheme of ['light', 'dark']) {
			test(`${scheme}`, async ({ page, context }) => {
				const shot = async (name: string) => {
					await page.waitForTimeout(400);
					await page.screenshot({
						path: `test-results/review/${size}-${scheme}-${name}.jpg`,
						quality: 85,
						type: 'jpeg'
					});
				};
				await context.grantPermissions(['geolocation']);
				await context.setGeolocation({ latitude: 43.6475, longitude: -79.4135 });
				await start(page, scheme);
				await open(page);
				await page.getByRole('textbox', EDITOR).click();
				await page.getByRole('textbox', EDITOR).pressSequentially('Lunch with Priya by the water.');
				await shot('1-empty');
				await page.getByRole('button', { name: 'Time', exact: true }).click();
				await page.getByLabel('Time', { exact: true }).last().fill('12:30');
				await shot('2-picking');
				await page.getByRole('button', { name: 'Done' }).click();
				await shot('3-set');
				await save(page);
				await open(page);
				await page.getByRole('textbox', EDITOR).click();
				await page.getByRole('textbox', EDITOR).pressSequentially('First coffee, no plans yet.');
				await page.getByRole('button', { name: /^For Today/ }).click();
				await page.getByRole('button', { name: 'Yesterday', exact: true }).click();
				await page.getByRole('button', { name: 'Time', exact: true }).click();
				await page.keyboard.press('Escape');
				await page.getByRole('button', { name: 'Time', exact: true }).click();
				await page.getByLabel('Time', { exact: true }).last().fill('08:05');
				await page.keyboard.press('Enter');
				await save(page);
				await shot('4-timeline');
				await page.locator('.entry-card').first().click();
				await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
				await shot('5-open');
				await page.getByRole('button', { name: 'Close journal entry' }).click();
				await expect(page.locator('.entry-editor')).toHaveCount(0);
				const chooser = page.waitForEvent('filechooser');
				await page.getByRole('button', { name: 'Add', exact: true }).click();
				await page.getByRole('menuitem', { name: 'Photo' }).click();
				const base64 = await page.evaluate(async () => {
					const canvas = new OffscreenCanvas(900, 600);
					const context = canvas.getContext('2d')!;
					const sky = context.createLinearGradient(0, 0, 0, 600);
					sky.addColorStop(0, '#3b6ea5');
					sky.addColorStop(1, '#f2c288');
					context.fillStyle = sky;
					context.fillRect(0, 0, 900, 600);
					const bytes = new Uint8Array(
						await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
					);
					let text = '';
					for (const byte of bytes) text += String.fromCharCode(byte);
					return btoa(text);
				});
				await (
					await chooser
				).setFiles({
					name: 'sky.png',
					mimeType: 'image/png',
					buffer: Buffer.from(base64, 'base64')
				});
				await page.getByRole('button', { name: 'Time', exact: true }).click();
				await page.getByLabel('Time', { exact: true }).last().fill('19:40');
				await shot('6-photo-picking');
				await page.keyboard.press('Enter');
				await shot('7-photo-set');
			});
		}
	});
}
