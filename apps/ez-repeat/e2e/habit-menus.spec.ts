import { expect, test, type Locator, type Page } from 'playwright/test';

test.use({ baseURL: 'http://127.0.0.1:1352' });

async function openNewHabit(page: Page) {
	await page.goto('/');
	const dialog = page.getByRole('dialog', { name: 'New habit' });
	// A click before the app has started does nothing, so try until the window opens.
	await expect(async () => {
		await page.getByRole('button', { name: 'Add habit' }).click();
		await expect(dialog).toBeVisible({ timeout: 1000 });
	}).toPass();
	return dialog;
}

/** The menu shows whole and clickable, and the window under it grows no scroll bar. */
async function expectWholeMenu(page: Page, menu: Locator, lastItem: Locator) {
	await expect(menu).toBeVisible();
	const body = page.locator('.modal-body');
	const overflow = await body.evaluate((element) => element.scrollHeight - element.clientHeight);
	expect(overflow).toBeLessThanOrEqual(1);

	const viewport = page.viewportSize()!;
	const box = (await menu.boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
	expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

	await lastItem.scrollIntoViewIfNeeded();
	const onTop = await lastItem.evaluate((element) => {
		const rect = element.getBoundingClientRect();
		const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
		return hit === element || element.contains(hit);
	});
	expect(onTop).toBe(true);
}

const sizes = [
	{ name: 'desktop', width: 1280, height: 720 },
	{ name: 'phone', width: 390, height: 700 }
];

for (const size of sizes) {
	test(`the New habit window's menus open whole, above the window, on ${size.name}`, async ({
		page
	}) => {
		await page.setViewportSize({ width: size.width, height: size.height });
		const dialog = await openNewHabit(page);

		await dialog.getByRole('button', { name: '1x', exact: true }).click();
		const frequency = page.getByRole('menu', { name: 'Habit frequency' });
		await expectWholeMenu(page, frequency, frequency.getByRole('button', { name: '9x' }));
		await frequency.getByRole('button', { name: '3x' }).click();
		await expect(frequency).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: '3x', exact: true })).toBeVisible();

		await dialog.getByRole('button', { name: 'daily', exact: true }).click();
		const recurrence = page.getByRole('menu', { name: 'Habit recurrence' });
		await expectWholeMenu(page, recurrence, recurrence.getByRole('button', { name: '3 days' }));
		await recurrence.getByRole('button', { name: 'Weeks' }).click();
		await expectWholeMenu(page, recurrence, recurrence.getByRole('button', { name: '3 weeks' }));
		await recurrence.getByRole('button', { name: 'Weekly' }).click();
		await expect(recurrence).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: 'weekly', exact: true })).toBeVisible();

		// Each tab names what it repeats by; the third picks days of the week.
		await dialog.getByRole('button', { name: 'weekly', exact: true }).click();
		const tabs = recurrence.locator('.segmented button');
		await expect(tabs).toHaveText(['Days', 'Weeks', 'Days of week']);
		await recurrence.getByRole('button', { name: 'Days of week', exact: true }).click();
		const everyOtherWeek = recurrence.getByRole('button', { name: 'Every other week' });
		await expectWholeMenu(page, recurrence, everyOtherWeek);
		await recurrence.getByRole('button', { name: 'Every week', exact: true }).click();
		await expect(recurrence).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: 'Mon, Wed, Fri', exact: true })).toBeVisible();

		// A click elsewhere in the window, or Escape, closes the menu and leaves the window open.
		await dialog.getByRole('button', { name: '3x', exact: true }).click();
		await expect(frequency).toBeVisible();
		await dialog.getByRole('heading', { name: 'New habit' }).click();
		await expect(frequency).toHaveCount(0);
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: '3x', exact: true }).click();
		await expect(frequency).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(frequency).toHaveCount(0);
	});
}

test("the New habit window's menus keep the dark theme's colours", async ({ page }) => {
	await page.goto('/');
	const darkMode = page.getByRole('button', { name: 'Dark mode' });
	await expect(async () => {
		await page.getByRole('button', { name: 'Open settings' }).click();
		await expect(darkMode).toBeVisible({ timeout: 1000 });
	}).toPass();
	await darkMode.click();
	await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
	const dialog = await openNewHabit(page);
	await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
	await dialog.getByRole('button', { name: 'daily', exact: true }).click();
	const recurrence = page.getByRole('menu', { name: 'Habit recurrence' });
	await expect(recurrence).toHaveCSS('background-color', 'rgb(26, 28, 30)');
	await expect(recurrence.getByRole('button', { name: 'Daily' })).toHaveCSS(
		'color',
		'rgb(241, 241, 236)'
	);
});
