import { expect, type BrowserContext, type Page } from 'playwright/test';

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
	userId: string;
	content: string;
	title: string;
	crdt: boolean;
	lineage: string | null;
	syncStatus: string;
	deletedAt: string | null;
}

/** Reads the pages store directly, whatever the app has open. */
export function readStored(page: Page): Promise<StoredPage[]> {
	return page.evaluate(
		() =>
			new Promise<StoredPage[]>((resolve, reject) => {
				const open = indexedDB.open('blank');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const read = db.transaction('pages').objectStore('pages').getAll();
					read.onsuccess = () => {
						db.close();
						resolve(
							(
								read.result as Array<{
									id: string;
									userId: string;
									content: string;
									title: string;
									crdt?: { lineage?: string };
									syncStatus: string;
									deletedAt?: string | null;
								}>
							).map((record) => ({
								id: record.id,
								userId: record.userId,
								content: record.content,
								title: record.title,
								crdt: !!record.crdt,
								lineage: record.crdt?.lineage ?? null,
								syncStatus: record.syncStatus,
								deletedAt: record.deletedAt ?? null
							}))
						);
					};
					read.onerror = () => reject(read.error);
				};
			})
	);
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
