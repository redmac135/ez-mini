import { expect, test } from 'playwright/test';
import { editorOf, mockAnonymous, openPages, readStored } from './support/helpers';

// Pages saved by Blank before version 4 live in the `blank` IndexedDB database. Blank 4 starts
// its own database, and imports those pages once so none becomes unreachable.

test('pages saved in the earlier database appear on first start, once, and the old database is left alone', async ({
	page,
	context
}) => {
	await mockAnonymous(context);
	await page.route('**/seed-legacy', (route) =>
		route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' })
	);
	await page.goto('/seed-legacy');
	await page.evaluate(
		() =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open('blank', 1);
				open.onupgradeneeded = () => {
					const db = open.result;
					db.createObjectStore('pages', { keyPath: ['userId', 'id'] });
					db.createObjectStore('settings', { keyPath: ['userId', 'key'] });
				};
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const base = {
						userId: 'anonymous',
						title: '',
						selectionStart: 0,
						selectionEnd: 0,
						createdAt: '2026-01-01T00:00:00.000Z',
						deletedAt: null,
						isEphemeral: false
					};
					const tx = db.transaction('pages', 'readwrite');
					tx.objectStore('pages').put({
						...base,
						id: 'legacy-one',
						content: 'Saved by the old Blank',
						updatedAt: '2026-01-03T00:00:00.000Z'
					});
					tx.objectStore('pages').put({
						...base,
						id: 'legacy-gone',
						content: 'Deleted long ago',
						updatedAt: '2026-01-02T00:00:00.000Z',
						deletedAt: '2026-01-02T00:00:00.000Z'
					});
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onerror = () => reject(tx.error);
				};
			})
	);

	await page.goto('/');
	await expect(editorOf(page)).toBeVisible();
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.content))
		.toEqual(['Saved by the old Blank']);
	await openPages(page);
	await expect(
		page
			.getByRole('navigation', { name: 'Page tabs' })
			.getByRole('button', { name: /Saved by/ })
			.first()
	).toBeVisible();

	await page.reload();
	await expect(editorOf(page)).toBeVisible();
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.content))
		.toEqual(['Saved by the old Blank']);

	const legacy = await page.evaluate(
		() =>
			new Promise<string[]>((resolve, reject) => {
				const open = indexedDB.open('blank');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const all = open.result.transaction('pages').objectStore('pages').getAllKeys();
					all.onsuccess = () => {
						open.result.close();
						resolve(all.result.map((key) => String((key as string[])[1])).sort());
					};
				};
			})
	);
	expect(legacy).toEqual(['legacy-gone', 'legacy-one']);
});
