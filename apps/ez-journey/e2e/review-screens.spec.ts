import { expect, test, type Page } from 'playwright/test';

// TEMPORARY: pictures for the pull request review of the drawer, menu and day picker fixes.
// Takes no stand on behaviour (journey.spec.ts does); remove before merging.

test.use({ baseURL: 'http://127.0.0.1:1353' });

async function start(page: Page, theme: 'light' | 'dark') {
	await page.goto('/');
	await page.evaluate((value) => localStorage.setItem('ez-journey-theme', value), theme);
	await page.reload();
	await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
	await expect(page.locator('body')).toHaveAttribute('data-theme', theme);
}

async function nightPhoto(page: Page) {
	const base64 = await page.evaluate(async () => {
		const canvas = new OffscreenCanvas(900, 1200);
		const context = canvas.getContext('2d')!;
		const sky = context.createLinearGradient(0, 0, 0, 1200);
		sky.addColorStop(0, '#05070c');
		sky.addColorStop(1, '#1b1d2a');
		context.fillStyle = sky;
		context.fillRect(0, 0, 900, 1200);
		for (let index = 0; index < 40; index += 1) {
			context.fillStyle = index % 3 ? '#f4e3b0' : '#e2513b';
			context.beginPath();
			context.arc((index * 137) % 900, 500 + ((index * 61) % 300), 4 + (index % 5), 0, 7);
			context.fill();
		}
		const blob = await canvas.convertToBlob({ type: 'image/png' });
		const bytes = new Uint8Array(await blob.arrayBuffer());
		let text = '';
		for (const byte of bytes) text += String.fromCharCode(byte);
		return btoa(text);
	});
	return Buffer.from(base64, 'base64');
}

for (const theme of ['light', 'dark'] as const) {
	test.describe(`review on a phone, ${theme}`, () => {
		test.use({ viewport: { width: 390, height: 844 } });

		test(`photos drawer opening, ${theme}`, async ({ page }, testInfo) => {
			await start(page, theme);
			await page.getByRole('button', { name: 'Open photos' }).click();
			await page.waitForTimeout(70);
			await page.screenshot({ path: testInfo.outputPath(`drawer-midway-${theme}.png`) });
			await page.waitForTimeout(500);
			await page.screenshot({ path: testInfo.outputPath(`drawer-open-${theme}.png`) });
		});
	});

	test(`app menu and day picker, ${theme}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1000, height: 760 });
		await start(page, theme);
		await page.getByRole('button', { name: 'Open app menu' }).click();
		await page.waitForTimeout(250);
		await page.screenshot({
			path: testInfo.outputPath(`menu-${theme}.png`),
			clip: { x: 500, y: 0, width: 500, height: 360 }
		});
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu', { name: 'App menu' })).toHaveCount(0);

		await page.getByRole('button', { name: 'Add', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Entry' }).click();
		await expect(page.locator('.entry-editor.fullscreen')).toBeVisible();
		await page.getByRole('textbox', { name: 'Markdown editor' }).click();
		const chooserPromise = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: 'Add a photo' }).click();
		const chooser = await chooserPromise;
		await chooser.setFiles({
			name: 'night.png',
			mimeType: 'image/png',
			buffer: await nightPhoto(page)
		});
		await expect(page.locator('.entry-editor img').first()).toBeVisible({ timeout: 15_000 });
		await page.waitForTimeout(400);
		await page.getByRole('button', { name: /^For Today/ }).click();
		await page.waitForTimeout(250);
		await page.screenshot({
			path: testInfo.outputPath(`day-picker-${theme}.png`),
			clip: { x: 0, y: 0, width: 1000, height: 520 }
		});
	});
}
