import { test } from 'playwright/test';
import * as Y from 'yjs';
import { emptyDataDirectory, removeDataDirectory, startApp } from '../e2e-native/app';
import { addPageTools } from '../e2e-native/page-tools';
import { usePage } from './app';
import { pageText } from './text';

for (const lines of [1000, 25000, 100000]) {
	test(`installed app, ${lines} lines`, async () => {
		const directory = await emptyDataDirectory();
		const text = pageText(lines);
		const doc = new Y.Doc();
		doc.getText('content').insert(0, text);
		const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
		let app = await startApp(directory);
		await addPageTools(app.page);
		await app.page.evaluate(async (encoded) => {
			const store = await (window as any).blankTools.open('sqlite');
			const at = new Date().toISOString();
			const meta = { scope: 'anonymous', id: crypto.randomUUID(), access: 'owner', createdAt: at, updatedAt: at, deletedAt: null, remote: false, serverSeq: '0' };
			const binary = atob(encoded);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
			await store.addLocalUpdate(meta.scope, meta.id, bytes, meta);
			localStorage.setItem('blank:active-page:anonymous', meta.id);
			sessionStorage.setItem('blank:active-page:anonymous', meta.id);
		}, update);
		await app.close();
		const opens: number[] = [];
		for (let round = 0; round < 3; round += 1) {
			app = await startApp(directory);
			await app.page.waitForFunction((n) => performance.getEntriesByName('blank:device-read').length > 0 && document.querySelectorAll('.editable .line').length >= n, lines, { timeout: 120_000 });
			opens.push(await app.page.evaluate(() => new Promise<number>((done) => requestAnimationFrame(() => setTimeout(() => done(performance.timeOrigin + performance.now()))))) - app.startedAt);
			if (round < 2) {
				await app.page.waitForTimeout(6000);
				await app.close();
			}
		}
		const log = (n: Record<string, number | string>) => console.log(`NATIVE ${JSON.stringify({ lines, ...n })}`);
		log({ what: 'open', whole: Math.round(opens.sort((a, b) => a - b)[1]!) });
		const cdp = await app.page.context().newCDPSession(app.page);
		await usePage(app.page, cdp, lines, log);
		await app.kill().catch(() => {});
		await removeDataDirectory(directory).catch(() => {});
	});
}
