// TEMPORARY: pictures of the New habit window's repeat menu for review. Remove before merge.
import { expect, test } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1352' });

const screens = [
	{ name: 'desktop', width: 900, height: 640, tab: 'Days' },
	{ name: 'desktop-weeks', width: 900, height: 640, tab: 'Weeks' },
	{ name: 'desktop-days-of-week', width: 900, height: 640, tab: 'Days of week' },
	{ name: 'phone-days-of-week', width: 390, height: 720, tab: 'Days of week' }
];

for (const screen of screens) {
	test(`review screen ${screen.name}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width: screen.width, height: screen.height });
		await page.goto('/');
		const dialog = page.getByRole('dialog', { name: 'New habit' });
		await expect(async () => {
			await page.getByRole('button', { name: 'Add habit' }).click();
			await expect(dialog).toBeVisible({ timeout: 1000 });
		}).toPass();
		await dialog.getByRole('button', { name: 'daily', exact: true }).click();
		const menu = page.getByRole('menu', { name: 'Habit recurrence' });
		await menu.getByRole('button', { name: screen.tab, exact: true }).click();
		await page.waitForTimeout(400);
		await page.screenshot({ path: testInfo.outputPath(`repeat-review-${screen.name}.png`) });
	});
}
