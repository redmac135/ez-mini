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

type PromptWindow = Window & {
	answerPrompt: (allow: boolean) => void;
	nextRequests: Array<'position' | 'timeout' | 'wait'>;
	givePosition: () => void;
};

/**
 * A browser whose location prompt stays open until the test answers it. Once allowed, each request
 * takes the next of `requests`: a position, the browser's timeout, or a wait until the test gives
 * the position.
 */
async function holdLocationPrompt(page: Page, requests: PromptWindow['nextRequests'] = []) {
	await page.addInitScript((planned) => {
		const view = window as unknown as PromptWindow;
		let permission: PermissionState = 'prompt';
		let atPrompt: Array<() => void> = [];
		let waiting: Array<() => void> = [];
		view.nextRequests = planned;
		view.answerPrompt = (allow) => {
			permission = allow ? 'granted' : 'denied';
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
			value: { query: async () => ({ state: permission }) }
		});
		Object.defineProperty(navigator, 'geolocation', {
			configurable: true,
			value: {
				getCurrentPosition(success: (value: unknown) => void, failure: (error: unknown) => void) {
					const answer = () => {
						if (permission === 'denied') return failure({ code: 1, message: 'denied' });
						const give = () => success({ coords: { latitude: 43.6475, longitude: -79.4135 } });
						const next = view.nextRequests.shift() ?? 'position';
						if (next === 'timeout') failure({ code: 3, message: 'timeout' });
						else if (next === 'wait') waiting.push(give);
						else give();
					};
					if (permission === 'prompt') atPrompt.push(answer);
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
	const data = (await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
	for (let i = 0; i * 4000 < data.length; i += 1)
		console.log(`PIC ${name} ${i} ${data.slice(i * 4000, (i + 1) * 4000)}`);
}

for (const [name, width, height] of [
	['desktop', 1100, 420],
	['phone', 390, 500]
] as const) {
	test(`review ${name}`, async ({ page }) => {
		await page.setViewportSize({ width, height });
		await page.goto('/');
		await waitForJourney(page);
		await holdLocationPrompt(page);
		await openNewEntry(page);
		await expect(page.getByRole('button', { name: 'Finding you…' })).toBeVisible();
		await page.waitForTimeout(500);
		await print(page, `place-${name}-1-finding`);
		await answerPrompt(page, false);
		await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
		await print(page, `place-${name}-2-refused`);
		await page.getByRole('button', { name: 'Place', exact: true }).click();
		await page.waitForTimeout(300);
		await print(page, `place-${name}-3-picker`);
		await page.keyboard.press('Escape');
		await answerPrompt(page, true);
		await page.getByRole('button', { name: 'Try again' }).click();
		await expect(page.getByRole('button', { name: /^Place: Toronto/ })).toBeVisible();
		await print(page, `place-${name}-4-found`);
	});
}
