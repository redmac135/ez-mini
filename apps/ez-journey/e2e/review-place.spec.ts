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

/** Opens the place picker signed in, where Google's places join the cities. */
async function openPickerSignedIn(page: Page) {
	const user = {
		sessionId: 'session-a',
		userId: 'user-a',
		email: 'journey@example.com',
		username: 'journey-user',
		createdAt: 1,
		lastUsedAt: 1,
		active: true
	};
	const answers: Record<string, unknown> = {
		'/auth/session': { activeSession: user, sessions: [user] },
		'/journey/entries': { entries: [], nextCursor: null },
		'/places/cities': { places: [{ label: 'Toronto, Canada', lat: 43.7, lon: -79.4, zone: null }] },
		'/places/autocomplete': {
			suggestions: [
				{ placeId: 'city', name: 'Toronto', detail: 'ON, Canada' },
				{ placeId: 'zoo', name: 'Toronto Zoo', detail: 'Meadowvale Road, Toronto, ON, Canada' }
			]
		}
	};
	await page.route('**/v1/**', (route) => {
		const { pathname } = new URL(route.request().url());
		const path = Object.keys(answers).find((end) => pathname.endsWith(end));
		return route.fulfill({ json: path ? answers[path] : {} });
	});
	await page.evaluate(() => localStorage.setItem('ez-journey-auto-location', 'off'));
	await page.reload();
	await waitForJourney(page);
	await openNewEntry(page);
	const picker = page.getByRole('dialog', { name: 'Where was this?' });
	const search = picker.getByRole('textbox', { name: 'Search places' });
	// The picker reads whether you are signed in as it opens, so open it until the account is there.
	await expect(async () => {
		if (await picker.isVisible()) await picker.getByRole('button', { name: 'Close' }).click();
		await page.getByRole('button', { name: 'Place', exact: true }).click();
		await expect(search).toHaveAttribute('placeholder', 'Search places', { timeout: 500 });
	}).toPass();
	return { picker, search };
}

async function print(page: Page, name: string) {
	const data = (await page.screenshot({ type: 'jpeg', quality: 70 })).toString('base64');
	for (let i = 0; i * 4000 < data.length; i += 1)
		console.log(`PIC ${name} ${i} ${data.slice(i * 4000, (i + 1) * 4000)}`);
}

for (const [name, width, height] of [
	['desktop', 1100, 560],
	['phone', 390, 640]
] as const) {
	test(`review ${name}`, async ({ page }) => {
		await page.setViewportSize({ width, height });
		await page.goto('/');
		await waitForJourney(page);
		const signedIn = await openPickerSignedIn(page);
		await signedIn.search.fill('Toronto');
		await expect(page.getByRole('button', { name: /^Toronto Zoo/ })).toBeVisible();
		await page.waitForTimeout(400);
		await print(page, `place-${name}-4-google`);
	});
}
