import { expect, test } from 'playwright/test';
import { RELEASE_VERSION } from '../packages/version/src/index.ts';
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
		const address = `https://${app}.ethanzhao.ca/`;
		// Every app's own code names the release it was built for, to tell the API.
		let named = false;
		page.on('response', async (response) => {
			if (!response.url().startsWith(address) || !response.url().endsWith('.js')) return;
			if ((await response.text().catch(() => '')).includes(VERSION)) named = true;
		});
		const answer = page.waitForResponse(
			(response) => response.url().startsWith(API) && response.request().method() === 'GET'
		);
		await page.goto(address);
		expect((await answer).status(), 'the API answers the app').toBe(200);
		await expect.poll(() => named, { message: `its code is ${VERSION}` }).toBe(true);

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
