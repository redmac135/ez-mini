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

async function openSettings(page: Page) {
	await page.getByRole('button', { name: 'Open app menu' }).click();
	await page.getByRole('menuitem', { name: 'Settings' }).click();
	await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
}

type PromptWindow = Window & {
	answerPrompt: (allow: boolean) => void;
	nextRequests: Array<'position' | 'unavailable' | 'wait'>;
	givePosition: () => void;
};

/**
 * A browser whose location prompt stays open until the test answers it. Once allowed, each request
 * takes the next of `requests`: a position, no position, or a wait until the test gives it.
 */
async function holdLocationPrompt(page: Page, requests: PromptWindow['nextRequests'] = []) {
	await page.addInitScript((planned) => {
		const view = window as unknown as PromptWindow;
		const permission = new EventTarget() as PermissionStatus & { state: PermissionState };
		Object.assign(permission, { state: 'prompt', onchange: null });
		let atPrompt: Array<() => void> = [];
		let waiting: Array<() => void> = [];
		view.nextRequests = planned;
		view.answerPrompt = (allow) => {
			Object.assign(permission, { state: allow ? 'granted' : 'denied' });
			permission.onchange?.(new Event('change'));
			const requests = atPrompt;
			atPrompt = [];
			for (const request of requests) request();
		};
		view.givePosition = () => {
			for (const give of waiting) give();
			waiting = [];
		};
		Object.defineProperty(navigator, 'permissions', {
			configurable: true,
			value: { query: async () => permission }
		});
		Object.defineProperty(navigator, 'geolocation', {
			configurable: true,
			value: {
				getCurrentPosition(success: (value: unknown) => void, failure: (error: unknown) => void) {
					const answer = () => {
						if (permission.state === 'denied') return failure({ code: 1, message: 'denied' });
						const give = () => success({ coords: { latitude: 43.6475, longitude: -79.4135 } });
						const next = view.nextRequests.shift() ?? 'position';
						if (next === 'unavailable') failure({ code: 2, message: 'unavailable' });
						else if (next === 'wait') waiting.push(give);
						else give();
					};
					if (permission.state === 'prompt') atPrompt.push(answer);
					else setTimeout(answer, 0);
				}
			}
		});
	}, requests);
	await page.reload();
	await waitForJourney(page);
}

const answerPrompt = (page: Page, allow: boolean) =>
	page.evaluate((allow) => (window as unknown as PromptWindow).answerPrompt(allow), allow);

async function print(page: Page, name: string) {
	const data = (await page.screenshot({ type: 'jpeg', quality: 70 })).toString('base64');
	for (let i = 0; i * 4000 < data.length; i += 1)
		console.log(`PIC ${name} ${i} ${data.slice(i * 4000, (i + 1) * 4000)}`);
}

for (const [name, width, height] of [
	['desktop', 1100, 600],
	['phone', 390, 640]
] as const) {
	test(`review ${name}`, async ({ page }) => {
		await page.setViewportSize({ width, height });
		await page.route('**/places/cities?**', (route) =>
			route.fulfill({
				json: {
					places: [{ label: 'Hamilton, Ontario, Canada', lat: 43.2, lon: -79.8, zone: null }]
				}
			})
		);
		await page.goto('/');
		await waitForJourney(page);
		await holdLocationPrompt(page);
		for (const [text, place] of [
			['Dinner in', 'Home'],
			['Slow morning', 'Home'],
			['Standup ran long', 'Office']
		] as const) {
			const editor = await openNewEntry(page);
			await page.getByRole('button', { name: /^(Place|Finding you…)$/ }).click();
			await page.getByRole('textbox', { name: 'Search places' }).fill(place);
			await page.getByRole('button', { name: `Use “${place}”` }).click();
			await editor.click();
			await editor.pressSequentially(text);
			await page.getByRole('button', { name: 'Save journal entry' }).click();
			await expect(page.locator('.entry-editor')).toHaveCount(0);
		}
		await openNewEntry(page);
		await answerPrompt(page, false);
		await expect(page.getByRole('button', { name: 'Automatic location off' })).toBeVisible();
		await page.waitForTimeout(300);
		await print(page, `place-${name}-0-off`);
		await page.getByRole('button', { name: 'Close new entry' }).click();
		await expect(page.locator('.entry-editor')).toHaveCount(0);
		await openSettings(page);
		await expect(
			page.getByRole('switch', { name: 'Automatically set location' })
		).not.toBeChecked();
		await page.waitForTimeout(300);
		await print(page, `place-${name}-1-settings`);
		await page.getByRole('button', { name: 'Done' }).click();
		await openNewEntry(page);
		await page.getByRole('button', { name: 'Place', exact: true }).click();
		await page.waitForTimeout(400);
		await print(page, `place-${name}-2-picker`);
		await page.getByRole('button', { name: 'Use my location' }).click();
		await expect(page.getByRole('button', { name: 'Failed to get location.' })).toBeVisible();
		await page.waitForTimeout(300);
		await print(page, `place-${name}-3-toast`);
		await page.getByRole('textbox', { name: 'Search places' }).fill('ha');
		await expect(page.getByRole('button', { name: /^Hamilton/ })).toBeVisible();
		await print(page, `place-${name}-4-cities`);
		await page.getByRole('textbox', { name: 'Search places' }).fill('ho');
		await page.waitForTimeout(600);
		await print(page, `place-${name}-5-own`);
	});
}
