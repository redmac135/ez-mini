/**
 * Times the packaged Windows app: from starting the process to the first paint, the saved page on
 * screen and the device's pages read. It drives the real app over WebView2's debugging port
 * (https://playwright.dev/docs/webview2) in a throwaway profile.
 *
 *   node scripts/native-startup.mjs <path to exe> [launches]
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright/test';
import * as Y from 'yjs';

if (process.platform !== 'win32') throw new Error('This measures the Windows app.');
const binary = resolve(process.argv[2] ?? 'src-tauri/target/release/ez-blank-native.exe');
const launches = Number(process.argv[3] ?? 9);
const PORT = 9333;
const EDITOR = '[role="textbox"][aria-label="Markdown editor"]';

const now = () => performance.timeOrigin + performance.now();
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function launch(profile) {
	const startedAt = now();
	const app = spawn(binary, [], {
		stdio: 'ignore',
		env: {
			...process.env,
			WEBVIEW2_USER_DATA_FOLDER: profile,
			WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`
		}
	});
	const exited = new Promise((done) => app.once('exit', done));
	const deadline = Date.now() + 60_000;
	let browser;
	while (!browser) {
		try {
			browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
		} catch (error) {
			if (Date.now() > deadline) throw error;
			await sleep(100);
		}
	}
	let page;
	while (!(page = browser.contexts()[0]?.pages()[0])) await sleep(50);
	await page.locator(EDITOR).waitFor({ timeout: 60_000 });
	return {
		page,
		startedAt,
		async close() {
			// Asks the window to close, as its close button does.
			spawnSync('taskkill', ['/PID', String(app.pid)]);
			const closed = await Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
			if (!closed) spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F']);
			await browser.close().catch(() => {});
			await exited;
			await sleep(700);
			return closed;
		}
	};
}

function pageUpdate(content) {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, content);
	const update = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	return Buffer.from(update).toString('base64');
}

const LINE = 'The quick brown fox jumps over the lazy dog and keeps on writing.\n';
const seeds = (count) =>
	Array.from({ length: count }, (_, index) => ({
		id: crypto.randomUUID(),
		update: pageUpdate(`# Page ${index}\n\n` + LINE.repeat(index === 0 ? 150 : 30))
	}));

/** Writes pages straight into the app's IndexedDB, as many edits over time would have. */
async function seedIndexedDb(page, pages) {
	await page.evaluate(async (rows) => {
		const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
		const db = await new Promise((done, fail) => {
			const open = indexedDB.open('blank-pages');
			open.onsuccess = () => done(open.result);
			open.onerror = () => fail(open.error);
		});
		const tx = db.transaction(['pages', 'updates'], 'readwrite');
		rows.forEach((row, index) => {
			const at = new Date(Date.now() - index * 1000).toISOString();
			tx.objectStore('pages').put({
				scope: 'anonymous',
				id: row.id,
				access: 'owner',
				createdAt: at,
				updatedAt: at,
				deletedAt: null,
				remote: false,
				serverSeq: '0'
			});
			tx.objectStore('updates').add({
				scope: 'anonymous',
				pageId: row.id,
				update: bytes(row.update),
				pending: 1
			});
		});
		await new Promise((done, fail) => {
			tx.oncomplete = done;
			tx.onerror = () => fail(tx.error);
		});
		localStorage.setItem('blank:active-page:anonymous', rows[0].id);
		sessionStorage.setItem('blank:active-page:anonymous', rows[0].id);
	}, pages);
}

async function readTimes(page) {
	await page.waitForFunction(() => performance.getEntriesByName('blank:device-read').length > 0);
	return page.evaluate(async () => {
		const lcp = await new Promise((done) => {
			new PerformanceObserver((list) => done(list.getEntries().at(-1)?.startTime ?? null)).observe({
				type: 'largest-contentful-paint',
				buffered: true
			});
			setTimeout(() => done(null), 500);
		});
		const paint = (name) =>
			performance.getEntriesByType('paint').find((entry) => entry.name === name)?.startTime;
		const navigation = performance.getEntriesByType('navigation')[0];
		return {
			origin: performance.timeOrigin,
			response: navigation?.responseEnd,
			firstPaint: paint('first-paint'),
			firstContent: paint('first-contentful-paint'),
			pageShown: lcp,
			deviceRead: performance.getEntriesByName('blank:device-read')[0].startTime,
			text: document.querySelector('[aria-label="Markdown editor"]')?.textContent?.length ?? 0
		};
	});
}

const rows = [];
for (const count of [1, 200]) {
	const profile = await mkdtemp(join(tmpdir(), 'blank-startup-'));
	try {
		let app = await launch(profile);
		const first = await readTimes(app.page);
		await seedIndexedDb(app.page, seeds(count));
		await app.close();
		// The launch after seeding writes the picture that later launches show first.
		app = await launch(profile);
		await sleep(1500);
		const graceful = await app.close();
		const samples = [];
		for (let index = 0; index < launches; index += 1) {
			app = await launch(profile);
			const times = await readTimes(app.page);
			await app.close();
			const from = times.origin - app.startedAt;
			samples.push({
				'web view starts': from,
				'first paint': from + times.firstPaint,
				'page on screen': from + (times.pageShown ?? NaN),
				'device read': from + times.deviceRead,
				'of which reading the device': times.deviceRead - times.firstPaint,
				text: times.text
			});
		}
		console.log(JSON.stringify({ count, graceful, first, samples }, null, 1));
		rows.push([
			`${count} ${count === 1 ? 'page' : 'pages'}`,
			...['web view starts', 'first paint', 'page on screen', 'device read'].map((key) => {
				const values = samples.map((sample) => sample[key]);
				return `${Math.round(median(values))} (${Math.round(Math.min(...values))}–${Math.round(Math.max(...values))})`;
			})
		]);
	} finally {
		await rm(profile, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
	}
}
const table = [
	`Milliseconds from starting the process, median of ${launches} launches (fastest–slowest).`,
	'',
	'| Device holds | Web view starts | First paint | Page on screen | Device read |',
	'| --- | --- | --- | --- | --- |',
	...rows.map((row) => `| ${row.join(' | ')} |`),
	''
].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, table);
