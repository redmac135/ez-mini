import { expect } from 'playwright/test';
import { test } from './app';
import { addPageTools } from './page-tools';

// The app's SQLite store, through the real page, bridge and Rust code, and the website's
// IndexedDB store in the same web view: both have to do what tests/support/store-contract.ts says.

for (const kind of ['sqlite', 'indexedDb'] as const) {
	test(`${kind} keeps the page store's contract`, async ({ start }) => {
		const { page } = await start();
		await addPageTools(page);
		expect(await page.evaluate((name) => window.blankTools.contract(name), kind)).toEqual([]);
	});
}
