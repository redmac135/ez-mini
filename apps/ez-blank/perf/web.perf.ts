import { chromium, test, type Page } from 'playwright/test';
import { FakeServer, accountA, pageUpdate, rememberSignIn } from '../e2e/support/fake-server';
import { usePage } from './app';
import { pageText } from './text';
import { serveBuild } from './server.mjs';

const CPU = Number(process.env.CPU ?? 1);
const SIZES = (process.env.SIZES ?? '100,1000,10000,25000,100000').split(',').map(Number);
const CHANNEL = process.env.CHANNEL || undefined;

for (const lines of SIZES) {
	for (const signedIn of [false, true]) {
		test(`${lines} lines ${signedIn ? 'signed in' : 'signed out'}`, async () => {
			const browser = await chromium.launch({ channel: CHANNEL });
			const site = await serveBuild(process.env.BUILD!, { latencyMs: 20 });
			const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
			const text = pageText(lines);
			const scope = signedIn ? accountA.userId : 'anonymous';
			const id = '00000000-0000-4000-8000-000000000000';
			const update = pageUpdate(text);
			let server: FakeServer | null = null;
			if (signedIn) {
				server = new FakeServer();
				await server.attach(context, [accountA]);
				await rememberSignIn(context, accountA);
				server.addPage(accountA, id, '');
				server.pages.get(id)!.log = [update];
			} else {
				await context.route(/supabase\.co|127\.0\.0\.1:54321/, (route) => route.abort());
				await context.route('http://localhost:1350/v1/**', (route) => route.fulfill({ json: { activeSession: null, sessions: [] } }));
			}
			const log = (numbers: Record<string, number | string>) =>
				console.log(`PERF ${JSON.stringify({ lines, chars: text.length, cpu: CPU, signedIn, ...numbers })}`);
			let page = await context.newPage();
			await page.goto(`${site.url}/robots.txt`);
			await seed(page, scope, [{ id, updates: [update] }], signedIn ? '1' : null, text);
			await page.close();

			const opened: Record<string, number>[] = [];
			for (let round = 0; round < 3; round += 1) {
				page = await context.newPage();
				const cdp = await context.newCDPSession(page);
				await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
				await page.addInitScript(() => {
					const marks: Record<string, number> = ((window as any).marks = {});
					const painted = (name: string) => {
						marks[name] = -1;
						requestAnimationFrame(() => setTimeout(() => (marks[name] = performance.now())));
					};
					const watch = () => {
						if (!marks.words && (document.querySelector('.editable .line')?.textContent || document.querySelector('#last-page div'))) painted('words');
						if (!marks.whole && performance.getEntriesByName('blank:device-read').length && document.querySelector('.editable .line')?.textContent) painted('whole');
						if (!(marks.words! > 0 && marks.whole! > 0)) requestAnimationFrame(watch);
					};
					requestAnimationFrame(watch);
				});
				await page.goto(site.url, { waitUntil: 'commit' });
				await page.waitForFunction(() => (window as any).marks?.words > 0 && (window as any).marks.whole > 0, null, { timeout: 120_000 });
				opened.push(await page.evaluate(() => (window as any).marks));
				if (round < 2) {
					await page.waitForTimeout(6000);
					await page.close();
				}
			}
			const mid = (key: string) => Math.round(opened.map((marks) => marks[key]!).sort((a, b) => a - b)[1]!);
			log({ what: 'open', words: mid('words'), whole: mid('whole') });
			const cdp = await context.newCDPSession(page);
			await page.waitForTimeout(2500);
			if (signedIn) {
				// What syncing a burst of typing costs the tab beyond the typing.
				await cdp.send('Performance.enable');
				const cpu = async () => ((await cdp.send('Performance.getMetrics')) as any).metrics.find((m: any) => m.name === 'TaskDuration').value * 1000;
				await page.evaluate(() => {
					const editor = document.querySelector<HTMLElement>('.editable')!;
					editor.focus();
					getSelection()!.collapse(editor.children[5]!, 0);
				});
				const calls = server!.requests.length;
				const before = await cpu();
				for (let index = 0; index < 20; index += 1) {
					await page.keyboard.press('k');
					await page.waitForTimeout(150);
				}
				await page.waitForTimeout(4000);
				log({ what: 'type 20 keys and sync', cpuPerKey: Math.round((await cpu()) - before) / 20, calls: server!.requests.length - calls });
			} else await usePage(page, cdp, lines, log);
			if (!signedIn) {
				const info = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo').catch(() => null);
				log({ what: 'processes', count: (info as any)?.processInfo?.length ?? 0 });
			}
			await browser.close();
			await site.close();
		});
	}
}

async function seed(page: Page, scope: string, pages: Array<{ id: string; updates: Uint8Array[] }>, cursor: string | null, first: string) {
	const payload = pages.map(({ id, updates }) => ({
		id,
		updates: updates.map((update) => Buffer.from(update).toString('base64'))
	}));
	await page.evaluate(
		({ scope, payload, cursor, first }) =>
			new Promise<void>((resolve, reject) => {
				if (first.length <= 1_000_000) localStorage.setItem(`blank:last-page:${scope}`, JSON.stringify({ pageId: payload[0]!.id, title: 'First', content: first, readOnly: false }));
				
				localStorage.setItem(`blank:active-page:${scope}`, payload[0]!.id);
				const open = indexedDB.open('blank-pages', 1);
				open.onupgradeneeded = () => {
					const db = open.result;
					db.createObjectStore('pages', { keyPath: ['scope', 'id'] }).createIndex('scope', 'scope');
					const updates = db.createObjectStore('updates', { keyPath: 'key', autoIncrement: true });
					updates.createIndex('page', ['scope', 'pageId']);
					updates.createIndex('pending', ['scope', 'pending']);
					updates.createIndex('scope', 'scope');
					db.createObjectStore('settings', { keyPath: ['scope', 'key'] });
				};
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(['pages', 'updates', 'settings'], 'readwrite');
					payload.forEach(({ id, updates }, index) => {
						const time = new Date(Date.UTC(2026, 0, 2) - index * 60_000).toISOString();
						tx.objectStore('pages').put({
							scope, id, access: 'owner', createdAt: time, updatedAt: time, deletedAt: null,
							remote: cursor !== null, serverSeq: cursor === null ? '0' : String(updates.length)
						});
						for (const update of updates) {
							tx.objectStore('updates').add({
								scope, pageId: id, pending: cursor === null ? 1 : 0,
								update: Uint8Array.from(atob(update), (character) => character.charCodeAt(0))
							});
						}
					});
					if (cursor !== null) tx.objectStore('settings').put({ scope, key: 'feedCursor', value: cursor });
					tx.oncomplete = () => (db.close(), resolve());
					tx.onerror = () => reject(tx.error);
				};
			}),
		{ scope, payload, cursor, first }
	);
}

