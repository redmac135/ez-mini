import { expect, type BrowserContext, type Page } from 'playwright/test';
import { readStored as readDevicePages } from './fake-server';

export const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Markdown editor' });

/** The page text as the editor shows it, line by line. */
export const shownText = (page: Page) =>
	editorOf(page).evaluate((editor) =>
		[...editor.querySelectorAll('.line')].map((line) => line.textContent).join('\n')
	);

export const count = (text: string, character: string) => text.split(character).length - 1;

/** The API every test talks to, answering as a signed-out device. Nothing external is reachable. */
export async function mockAnonymous(context: BrowserContext, requests: string[] = []) {
	await context.route(/supabase\.co/, (route) => route.abort());
	await context.route('http://localhost:1350/v1/**', (route) => {
		requests.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
		return route.fulfill({ json: { activeSession: null, sessions: [] } });
	});
}

export interface StoredPage {
	id: string;
	scope: string;
	access: string;
	content: string;
	pending: boolean;
	deletedAt: string | null;
}

/** Reads the device's pages straight from IndexedDB, whatever the app has open. */
export async function readStored(page: Page): Promise<StoredPage[]> {
	const pages = await readDevicePages(page);
	return pages.map(({ text, ...rest }) => ({ ...rest, content: text }));
}

/** Makes a tab miss every notice other tabs post, as a tab that was frozen or asleep would. */
export function dropBroadcastNotices(page: Page) {
	return page.addInitScript(() => {
		if (typeof BroadcastChannel === 'undefined') return;
		Object.defineProperty(BroadcastChannel.prototype, 'onmessage', {
			configurable: true,
			get: () => null,
			set: () => {}
		});
	});
}

/** The page chrome hides itself while typing; the pointer reveals it. */
export async function openPages(page: Page) {
	await page.bringToFront();
	await expect(async () => {
		await page.mouse.move(20, 20);
		await page.mouse.move(10, 10);
		await page.getByRole('button', { name: 'Open pages' }).click({ timeout: 1000 });
	}).toPass();
}

export async function openSettings(page: Page) {
	await page.bringToFront();
	await expect(async () => {
		await page.mouse.move(400, 20);
		await page.mouse.move(380, 10);
		await page.getByRole('button', { name: 'Open editor settings' }).click({ timeout: 1000 });
	}).toPass();
}
