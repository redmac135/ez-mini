import { chromium, type FullConfig } from 'playwright/test';

const appUrls = [
	'http://127.0.0.1:1351',
	'http://127.0.0.1:1352',
	'http://127.0.0.1:1353',
	'http://127.0.0.1:1355',
	'http://127.0.0.1:1357'
];

/**
 * A Vite dev server answers its readiness probe before it has compiled any app module, so the
 * first test to load an app pays for the cold compile and can miss its five-second assertions.
 * Loading each app once in a real browser before the tests start moves that cost out of them.
 * Vite's dependency pre-bundling can reload the page once, so each app is loaded twice.
 */
export default async function warmUp(config: FullConfig) {
	const launchOptions = config.projects[0]?.use.launchOptions;
	const browser = await chromium.launch(launchOptions);
	try {
		await Promise.all(
			appUrls.map(async (url) => {
				const page = await browser.newPage();
				try {
					for (let load = 0; load < 2; load += 1) {
						await page.goto(url, { timeout: 120_000 });
						await page.waitForLoadState('networkidle', { timeout: 120_000 });
					}
				} finally {
					await page.close();
				}
			})
		);
	} finally {
		await browser.close();
	}
}
