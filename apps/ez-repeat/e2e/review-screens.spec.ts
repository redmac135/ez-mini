// TEMPORARY: pictures of the New habit window's menus for review. Remove before merge.
import { expect, test, type Page } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1352' });

async function openNewHabit(page: Page) {
	await page.goto('/');
	const dialog = page.getByRole('dialog', { name: 'New habit' });
	await expect(async () => {
		await page.getByRole('button', { name: 'Add habit' }).click();
		await expect(dialog).toBeVisible({ timeout: 1000 });
	}).toPass();
}

async function useDark(page: Page) {
	const darkMode = page.getByRole('button', { name: 'Dark mode' });
	await expect(async () => {
		await page.getByRole('button', { name: 'Open settings' }).click();
		await expect(darkMode).toBeVisible({ timeout: 1000 });
	}).toPass();
	await darkMode.click();
	await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
}

const screens = [
	{ name: 'desktop-count', width: 900, height: 640, dark: false, chip: '1x' },
	{ name: 'desktop-repeat', width: 900, height: 640, dark: false, chip: 'daily' },
	{ name: 'desktop-count-dark', width: 900, height: 640, dark: true, chip: '1x' },
	{ name: 'phone-repeat', width: 390, height: 720, dark: false, chip: 'daily' }
];

for (const screen of screens) {
	test(`review screen ${screen.name}`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width: screen.width, height: screen.height });
		await page.goto('/');
		if (screen.dark) await useDark(page);
		await page.mouse.click(5, screen.height - 5);
		await openNewHabit(page);
		if (screen.dark) await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
		await page.getByRole('button', { name: screen.chip, exact: true }).click();
		await page.waitForTimeout(400);
		await page.screenshot({ path: testInfo.outputPath(`repeat-review-${screen.name}.png`) });
	});
}
