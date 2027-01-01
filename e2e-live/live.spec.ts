import { expect, test } from 'playwright/test';
import { CLIENT_HEADER, RELEASE_VERSION } from '../packages/version/src/index.ts';
import { APPS } from '../e2e-offline/apps';

// Production, from the outside: every app opens, runs the version just released, reaches the API
// and keeps what someone writes. Nobody is signed in, so nothing leaves the test's own browser.

/** The version that has to be live. Only a try-out against an older release sets it. */
const VERSION = process.env.EXPECTED_VERSION ?? RELEASE_VERSION;
const API = 'https://mini.api.ethanzhao.ca/v1/';

for (const [app, steps] of Object.entries(APPS)) {
	test(`${app} opens at ${VERSION}, and keeps what is written`, async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		const answer = page.waitForResponse(
			(response) => response.url().startsWith(API) && response.request().method() === 'GET'
		);
		await page.goto(`https://${app}.ethanzhao.ca/`);
		const response = await answer;
		expect(response.status(), 'the API answers the app').toBe(200);
		expect(await response.request().headerValue(CLIENT_HEADER)).toBe(`${app}@${VERSION}`);

		await steps.write(page, 'Releasecheck');
		await page.reload();
		await steps.shows(page, 'Releasecheck');
		expect(errors, 'nothing breaks along the way').toEqual([]);
	});
}

test('the home page lists the apps', async ({ page }) => {
	await page.goto('https://mini.ethanzhao.ca/');
	for (const app of Object.keys(APPS)) {
		await expect(page.locator(`a[href^="https://${app}.ethanzhao.ca"]`)).toBeVisible();
	}
});
