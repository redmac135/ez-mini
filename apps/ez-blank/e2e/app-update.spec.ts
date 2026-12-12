import { expect, test, type Page } from 'playwright/test';
import { editorOf, mockAnonymous, readStored } from './support/helpers';

// What the service worker says to a page when a newer version of the app takes over. The worker
// itself is not running under the dev server, so its messages are delivered the way it sends
// them: as message events on `navigator.serviceWorker`.
const PREPARE_RELOAD = 'blank-prepare-reload';
const UPDATE_READY = 'blank-update-ready';

async function tellUpdateReady(page: Page) {
	await page.evaluate((type) => {
		navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type } }));
	}, UPDATE_READY);
}

/** Asks the page whether it can be reloaded, as the worker does for a hidden tab. */
function askToReload(page: Page) {
	return page.evaluate(
		(type) =>
			new Promise<unknown>((resolve) => {
				const channel = new MessageChannel();
				channel.port1.onmessage = (event) => resolve(event.data);
				setTimeout(() => resolve('no answer'), 8000);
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
const isSamePage = (page: Page) =>
	page.evaluate(
		() => (window as unknown as { marker?: string }).marker === 'this page, not a reload'
	);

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
	page.getByRole('status').filter({ hasText: 'A new version of Blank is ready' });

test.describe('a newer version of the app takes over', () => {
	test('a visible tab is told, keeps running, and reloads only when asked', async ({ context }) => {
		const page = await openWithText(context, 'before the update');
		await markPage(page);
		await tellUpdateReady(page);

		await expect(updateNotice(page)).toBeVisible();
		await page.waitForTimeout(3500);
		expect(await isSamePage(page), 'a visible tab is not reloaded by itself').toBe(true);
		await expect(editorOf(page)).toContainText('before the update');

		await updateNotice(page).getByRole('button', { name: 'Reload' }).click();
		await expect.poll(() => isSamePage(page)).toBe(false);
		await expect(editorOf(page)).toContainText('before the update');
		expect((await readStored(page)).map((entry) => entry.content)).toEqual(['before the update']);
	});

	test('the page answers that it can be reloaded, with its typing on the device', async ({
		context
	}) => {
		const page = await openWithText(context, 'saved');
		await page.keyboard.type(' and then more');
		const answer = await askToReload(page);

		expect(answer).toEqual({ ready: true });
		expect((await readStored(page)).map((entry) => entry.content)).toEqual(['saved and then more']);
	});

	test('a page whose device refused a save says it is not ready, and keeps its text on screen', async ({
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

		expect(await askToReload(page)).toEqual({ ready: false });

		await markPage(page);
		await tellUpdateReady(page);
		await updateNotice(page).getByRole('button', { name: 'Reload' }).click();
		await page.waitForTimeout(1000);
		expect(await isSamePage(page), 'the Reload button does not discard unsaved text').toBe(true);
		await expect(editorOf(page)).toContainText('only in this tab');
	});

	test('a tab that was in use reloads itself once it has been out of sight for a while', async ({
		context
	}) => {
		const page = await openWithText(context, 'left in the background');
		await markPage(page);
		await tellUpdateReady(page);
		await setVisibility(page, 'hidden');

		await expect.poll(() => isSamePage(page), { timeout: 15000 }).toBe(false);
		await expect(editorOf(page)).toContainText('left in the background');
	});

	test('a tab that comes back before the quiet period ends is not reloaded', async ({
		context
	}) => {
		const page = await openWithText(context, 'looked away briefly');
		await markPage(page);
		await tellUpdateReady(page);
		await setVisibility(page, 'hidden');
		await page.waitForTimeout(600);
		await setVisibility(page, 'visible');
		await page.waitForTimeout(4000);

		expect(await isSamePage(page)).toBe(true);
		await expect(updateNotice(page)).toBeVisible();
	});

	test('a hidden tab with text the device refused is not reloaded', async ({ context }) => {
		const page = await openWithText(context, 'on the device');
		await page.evaluate(() => {
			IDBObjectStore.prototype.put = () => {
				throw new DOMException('The device is full', 'QuotaExceededError');
			};
		});
		await page.keyboard.type(' only in this tab');
		await expect(page.getByRole('alert').filter({ hasText: 'could not save' })).toBeVisible();
		await markPage(page);
		await tellUpdateReady(page);
		await setVisibility(page, 'hidden');
		await page.waitForTimeout(5000);

		expect(await isSamePage(page)).toBe(true);
		await setVisibility(page, 'visible');
		await expect(editorOf(page)).toContainText('only in this tab');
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
