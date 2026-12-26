import { expect, test, type Page } from 'playwright/test';
import * as Y from 'yjs';
import { editorOf, mockAnonymous, readStored } from './support/helpers';

// What a page does when a newer version of the app takes over, however busy it is. The dev server
// has no working service worker, so what a real one causes is acted out here: events on
// `navigator.serviceWorker`. e2e-offline/ runs the built apps with their real workers.
const PREPARE_RELOAD = 'blank-prepare-reload';

/** A first worker takes the page, as on a first visit, and then the worker of a newer version. */
async function tellUpdateReady(page: Page) {
	await page.evaluate(() => {
		for (let worker = 0; worker < 2; worker += 1) {
			navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
		}
	});
}

/**
 * Asks the page whether it can be reloaded, as the worker does for a hidden tab, and returns
 * everything the page said up to its final answer.
 */
function askToReload(page: Page) {
	return page.evaluate(
		(type) =>
			new Promise<unknown[]>((resolve) => {
				const channel = new MessageChannel();
				const said: unknown[] = [];
				channel.port1.onmessage = (event) => {
					said.push(event.data);
					if (typeof (event.data as { ready?: unknown }).ready === 'boolean') resolve(said);
				};
				setTimeout(() => resolve([...said, 'no answer']), 8000);
				navigator.serviceWorker.dispatchEvent(
					new MessageEvent('message', { data: { type }, ports: [channel.port2] })
				);
			}),
		PREPARE_RELOAD
	);
}

/** Makes the tab report itself hidden or visible, as the browser does when it is switched away from. */
function setVisibility(page: Page, state: 'hidden' | 'visible') {
	return page.evaluate((next) => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next });
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => next === 'hidden' });
		document.dispatchEvent(new Event('visibilitychange'));
	}, state);
}

const markPage = (page: Page) =>
	page.evaluate(() => {
		(window as unknown as { marker: string }).marker = 'this page, not a reload';
	});
// A page that is navigating away is not the same page any more.
const isSamePage = (page: Page) =>
	page
		.evaluate(() => (window as unknown as { marker?: string }).marker === 'this page, not a reload')
		.catch(() => false);

async function openWithText(context: Parameters<typeof mockAnonymous>[0], text: string) {
	await mockAnonymous(context);
	const page = await context.newPage();
	await page.goto('/');
	await editorOf(page).click();
	await page.keyboard.type(text);
	await expect
		.poll(async () => (await readStored(page)).map((entry) => entry.content))
		.toContain(text);
	return page;
}

const updateNotice = (page: Page) =>
	page.getByRole('status').filter({ hasText: 'A newer version of the app is available.' });

test.describe('a newer version of the app takes over', () => {
	test('a visible tab is told, keeps running, and reloads only when asked', async ({ context }) => {
		const page = await openWithText(context, 'before the update');
		await markPage(page);
		await tellUpdateReady(page);

		await expect(updateNotice(page)).toBeVisible();
		// The button says what to do, so the words only say what happened (issue #71).
		await expect(updateNotice(page)).toHaveText(
			/^\s*A newer version of the app is available\.\s*Reload\s*$/
		);
		// The button sits at the notice's right edge, on a computer and on a phone.
		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 800 });
			const box = (await updateNotice(page).boundingBox())!;
			const button = (await updateNotice(page)
				.getByRole('button', { name: 'Reload' })
				.boundingBox())!;
			expect(box.x + box.width - (button.x + button.width)).toBeLessThanOrEqual(16);
			expect(button.y).toBeGreaterThanOrEqual(box.y);
			expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height);
		}
		await page.waitForTimeout(3500);
		expect(await isSamePage(page), 'a visible tab is not reloaded by itself').toBe(true);
		await expect(editorOf(page)).toContainText('before the update');

		await updateNotice(page).getByRole('button', { name: 'Reload' }).click();
		await expect.poll(() => isSamePage(page)).toBe(false);
		await expect(editorOf(page)).toContainText('before the update', { timeout: 30000 });
		expect((await readStored(page)).map((entry) => entry.content)).toEqual(['before the update']);
	});

	test('the page answers that it can be reloaded, with its typing on the device', async ({
		context
	}) => {
		const page = await openWithText(context, 'saved');
		await page.keyboard.type(' and then more');
		const answer = await askToReload(page);

		expect(answer).toEqual([{ ack: true }, { ready: true }]);
		expect((await readStored(page)).map((entry) => entry.content)).toEqual(['saved and then more']);
	});

	test('a page whose save is slow acknowledges at once and answers only once its text is stored', async ({
		context
	}) => {
		const page = await openWithText(context, 'saved');
		// Another connection keeps a write open on the pages store, so the page's next save waits.
		await page.evaluate(
			() =>
				new Promise<void>((resolve, reject) => {
					const flags = window as unknown as { releaseHold?: boolean };
					flags.releaseHold = false;
					const open = indexedDB.open('blank-pages');
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const tx = db.transaction(['pages', 'updates'], 'readwrite');
						const store = tx.objectStore('updates');
						const spin = () => {
							if (!flags.releaseHold) store.count().onsuccess = spin;
						};
						tx.oncomplete = () => db.close();
						spin();
						resolve();
					};
				})
		);
		await page.keyboard.type(' while the device was slow');
		await expect(editorOf(page)).toContainText('saved while the device was slow');

		const HOLD_MS = 4000;
		const result = await page.evaluate(
			({ type, holdMs }) =>
				new Promise<{
					ackAfter: number | null;
					answerAfter: number;
					answer: unknown;
					storedAtAnswer: number[][];
				}>((resolve) => {
					const asked = performance.now();
					let ackAfter: number | null = null;
					const channel = new MessageChannel();
					channel.port1.onmessage = (event) => {
						const data = event.data as { ack?: boolean; ready?: boolean };
						if (data.ack) {
							ackAfter = performance.now() - asked;
							return;
						}
						const answerAfter = performance.now() - asked;
						const open = indexedDB.open('blank-pages');
						open.onsuccess = () => {
							const read = open.result.transaction('updates').objectStore('updates').getAll();
							read.onsuccess = () => {
								open.result.close();
								resolve({
									ackAfter,
									answerAfter,
									answer: data,
									storedAtAnswer: (read.result as Array<{ update: Uint8Array }>).map((record) => [
										...record.update
									])
								});
							};
						};
					};
					navigator.serviceWorker.dispatchEvent(
						new MessageEvent('message', { data: { type }, ports: [channel.port2] })
					);
					setTimeout(() => {
						(window as unknown as { releaseHold?: boolean }).releaseHold = true;
					}, holdMs);
				}),
			{ type: PREPARE_RELOAD, holdMs: HOLD_MS }
		);

		// Workers of earlier versions wait 1.5 s for it; this page's save took longer than that.
		expect(result.ackAfter).not.toBeNull();
		expect(result.ackAfter!).toBeLessThan(1500);
		expect(result.answerAfter).toBeGreaterThanOrEqual(HOLD_MS);
		expect(result.answer).toEqual({ ready: true });
		const stored = new Y.Doc();
		for (const update of result.storedAtAnswer) Y.applyUpdate(stored, new Uint8Array(update));
		expect(stored.getText('content').toString()).toEqual('saved while the device was slow');
	});

	test('a page whose device refused a save says it is not ready, and neither Reload nor hiding reloads it', async ({
		context
	}) => {
		const page = await openWithText(context, 'on the device');
		await page.evaluate(() => {
			IDBObjectStore.prototype.put = () => {
				throw new DOMException('The device is full', 'QuotaExceededError');
			};
		});
		await page.keyboard.type(' only in this tab');
		await expect(page.getByRole('alert').filter({ hasText: 'could not save' })).toBeVisible();

		expect(await askToReload(page)).toEqual([{ ack: true }, { ready: false }]);

		await markPage(page);
		await tellUpdateReady(page);
		await updateNotice(page).getByRole('button', { name: 'Reload' }).click();
		await page.waitForTimeout(1000);
		expect(await isSamePage(page), 'the Reload button does not discard unsaved text').toBe(true);

		await setVisibility(page, 'hidden');
		await page.waitForTimeout(5000);
		expect(await isSamePage(page), 'hiding does not discard unsaved text').toBe(true);
		await setVisibility(page, 'visible');
		await expect(editorOf(page)).toContainText('only in this tab');
	});

	test('a tab that was in use when told is never reloaded by being hidden, however long', async ({
		context
	}) => {
		const page = await openWithText(context, 'left in the background');
		await markPage(page);
		await tellUpdateReady(page);
		await expect(updateNotice(page)).toBeVisible();
		await setVisibility(page, 'hidden');
		await page.waitForTimeout(6000);

		expect(await isSamePage(page), 'a hidden tab does not reload itself').toBe(true);
		await setVisibility(page, 'visible');
		await expect(updateNotice(page)).toBeVisible();
		await expect(editorOf(page)).toContainText('left in the background');
	});

	test('after being hidden, the Reload button still reloads the tab and keeps its text', async ({
		context
	}) => {
		const page = await openWithText(context, 'looked away');
		await markPage(page);
		await tellUpdateReady(page);
		await setVisibility(page, 'hidden');
		await page.waitForTimeout(3500);
		await setVisibility(page, 'visible');
		expect(await isSamePage(page)).toBe(true);

		await updateNotice(page).getByRole('button', { name: 'Reload' }).click();
		await expect.poll(() => isSamePage(page)).toBe(false);
		await expect(editorOf(page)).toContainText('looked away', { timeout: 30000 });
		expect((await readStored(page)).map((entry) => entry.content)).toEqual(['looked away']);
	});

	test('nothing is shown when no newer version has been announced', async ({ context }) => {
		const page = await openWithText(context, 'ordinary day');
		await markPage(page);
		await setVisibility(page, 'hidden');
		await page.waitForTimeout(3500);
		expect(await isSamePage(page), 'hiding a tab alone never reloads it').toBe(true);
		await setVisibility(page, 'visible');
		await expect(updateNotice(page)).toHaveCount(0);
	});
});
