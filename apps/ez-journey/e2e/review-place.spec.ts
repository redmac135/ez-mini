import { expect, test, type Page } from 'playwright/test';

// TEMPORARY: pictures for review. Removed before merge.
test.use({ baseURL: 'http://127.0.0.1:1353' });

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

async function openNewEntry(page: Page) {
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Entry' }).click();
	const screen = page.locator('.entry-editor.fullscreen');
	await expect(screen).toBeVisible();
	return screen.getByRole('textbox', { name: 'Markdown editor' });
}

async function print(page: Page, name: string) {
	const data = (await page.screenshot({ type: 'jpeg', quality: 70 })).toString('base64');
	for (let i = 0; i * 4000 < data.length; i += 1)
		console.log(`PIC ${name} ${i} ${data.slice(i * 4000, (i + 1) * 4000)}`);
}

test.use({ timezoneId: 'America/Toronto' });

for (const [name, width, height] of [
	['desktop', 1100, 560],
	['phone', 390, 640]
] as const) {
	for (const located of [true, false]) {
		test(`review ${name} ${located}`, async ({ page, context }) => {
			if (located) {
				await context.grantPermissions(['geolocation']);
				await context.setGeolocation({ latitude: 43.6532, longitude: -79.3832 });
			}
			await page.setViewportSize({ width, height });
			await page.route('**/places/cities**', (route) => route.abort());
			await page.goto('/');
			if (!located) {
				await page.evaluate(() => localStorage.setItem('ez-journey-auto-location', 'off'));
				await page.reload();
			}
			await waitForJourney(page);
			await openNewEntry(page);
			const chip = located ? /^Place: Toronto, where you are now/ : /^Place$/;
			await page.getByRole('button', { name: chip }).click();
			const picker = page.getByRole('dialog', { name: 'Where was this?' });
			await picker.getByRole('textbox', { name: 'Search places' }).fill('London');
			await expect(picker.getByRole('button', { name: /^London\s+Canada/ })).toBeVisible();
			await page.waitForTimeout(400);
			await print(page, `${name}-${located ? 'on' : 'off'}`);
		});
	}
}
