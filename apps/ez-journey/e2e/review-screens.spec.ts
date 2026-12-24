// TEMPORARY: pictures for review. Removed before merging.
import { expect, test } from 'playwright/test';

for (const [size, use] of [
	['desktop', { viewport: { width: 1440, height: 800 } }],
	['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]
] as const) {
	test.describe(size, () => {
		test.use({ ...use, deviceScaleFactor: 2, timezoneId: 'America/Toronto', locale: 'en-US' });
		for (const scheme of ['light', 'dark']) {
			test(`${scheme}`, async ({ page }) => {
				const shot = async (name: string) => {
					await page.waitForTimeout(400);
					await page.screenshot({
						path: `test-results/review/${size}-${scheme}-${name}.jpg`,
						quality: 85,
						type: 'jpeg'
					});
				};
				await page.goto('http://127.0.0.1:1353/');
				await expect
					.poll(() =>
						page.evaluate(async () =>
							(await indexedDB.databases()).some((database) => database.name === 'journey')
						)
					)
					.toBe(true);
				await page.evaluate(async (scheme) => {
					localStorage.setItem('ez-journey-theme', scheme);
					const db = await new Promise<IDBDatabase>((resolve, reject) => {
						const request = indexedDB.open('journey', 3);
						request.onsuccess = () => resolve(request.result);
						request.onerror = () => reject(request.error);
					});
					const base = {
						userId: 'anonymous',
						deletedAt: null,
						lastSyncedAt: null,
						lastRemoteChangeAt: null
					};
					const tx = db.transaction('entries', 'readwrite');
					tx.objectStore('entries').put({
						...base,
						id: 'review-a',
						place: 'Harbourfront',
						text: 'Walked down to the lake before work. Cold but clear, and the water was completely still.\n\nStayed longer than I meant to. Bring gloves next time.',
						createdAt: '2026-12-23T13:02:00.000Z',
						updatedAt: '2026-12-24T02:41:00.000Z'
					});
					tx.objectStore('entries').put({
						...base,
						id: 'review-b',
						place: 'Kensington Market',
						text: 'Dinner with everyone at the market. We stayed until they stacked the chairs.',
						createdAt: '2026-12-19T23:30:00.000Z',
						writtenAt: '2026-12-23T02:14:00.000Z',
						updatedAt: '2026-12-23T02:14:00.000Z'
					});
					await new Promise<void>((resolve) => (tx.oncomplete = () => resolve()));
					db.close();
				}, scheme);
				await page.reload();
				await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
				for (const [id, name] of [
					['review-a', '1-changed'],
					['review-b', '3-earlier-day']
				]) {
					await page.locator(`[data-entry-id="${id}"]`).click();
					await expect(page.locator('.entry-editor')).not.toHaveClass(/waiting|moving/);
					if (id === 'review-a') await shot('0-closed');
					await page.getByRole('button', { name: 'Entry details' }).click();
					await shot(name!);
					await page.keyboard.press('Escape');
					await page.getByRole('button', { name: 'Close journal entry' }).click();
					await expect(page.locator('.entry-editor')).toHaveCount(0);
				}
			});
		}
	});
}
