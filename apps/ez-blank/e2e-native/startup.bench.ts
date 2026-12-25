import { appendFile } from 'node:fs/promises';
import * as Y from 'yjs';
import {
	editorOf,
	emptyDataDirectory,
	removeDataDirectory,
	startAgain,
	startApp,
	test,
	type RunningApp
} from './app';
import { addPageTools, type StoreKind } from './page-tools';
import { minimizeWindow } from './windows';

// Not a check but a measurement, of the app as it is installed: how long after starting the
// process the window shows something, the saved page and all pages, and how long a minimized
// Blank takes to come back; and the same reads and saves on IndexedDB, which the website uses.
// The table goes to the run's summary.

const LAUNCHES = 7;
const LINE = 'The quick brown fox jumps over the lazy dog and keeps on writing.\n';

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
const show = (values: number[], digits = 0) =>
	`${median(values).toFixed(digits)} (${Math.min(...values).toFixed(digits)} to ${Math.max(...values).toFixed(digits)})`;

function pageUpdate(content: string) {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, content);
	const update = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	return Buffer.from(update).toString('base64');
}

/** Fills both stores with the same pages; the first is the one the app opens on. */
async function seed({ page }: RunningApp, count: number) {
	const updates = Array.from({ length: count }, (_, index) =>
		pageUpdate(`# Page ${index}\n\n${LINE.repeat(index === 0 ? 150 : 30)}`)
	);
	await addPageTools(page);
	await page.evaluate(async (pages) => {
		const stores = [
			await window.blankTools.open('sqlite'),
			await window.blankTools.open('indexedDb')
		];
		for (const [index, encoded] of pages.entries()) {
			const update = Uint8Array.from(atob(encoded), (letter) => letter.charCodeAt(0));
			const at = new Date(Date.now() - index * 1000).toISOString();
			const meta = {
				scope: 'anonymous',
				id: crypto.randomUUID(),
				access: 'owner' as const,
				createdAt: at,
				updatedAt: at,
				deletedAt: null,
				remote: false,
				serverSeq: '0'
			};
			for (const store of stores) await store.addLocalUpdate(meta.scope, meta.id, update, meta);
			if (index === 0) {
				localStorage.setItem('blank:active-page:anonymous', meta.id);
				sessionStorage.setItem('blank:active-page:anonymous', meta.id);
			}
		}
	}, updates);
}

async function timesOf({ page, startedAt }: RunningApp) {
	await page.waitForFunction(() => performance.getEntriesByName('blank:device-read').length > 0);
	const times = await page.evaluate(async () => {
		const largest = await new Promise<number>((done) => {
			new PerformanceObserver((list) => done(list.getEntries().at(-1)!.startTime)).observe({
				type: 'largest-contentful-paint',
				buffered: true
			});
			setTimeout(() => done(NaN), 1000);
		});
		return {
			origin: performance.timeOrigin,
			paint: performance.getEntriesByName('first-contentful-paint')[0]!.startTime,
			largest,
			read: performance.getEntriesByName('blank:device-read')[0]!.startTime
		};
	});
	const from = times.origin - startedAt;
	return {
		webView: from,
		paint: from + times.paint,
		page: from + times.largest,
		read: from + times.read
	};
}

/** From opening Blank again to its minimized window being back. */
async function timeResume(app: RunningApp, directory: string) {
	minimizeWindow(app.process.pid!);
	const from = performance.now();
	await startAgain(directory);
	return performance.now() - from;
}

/** The first read after a start, the one a return to Blank does, and a hundred saves in a row. */
async function timeStore({ page }: RunningApp, kind: StoreKind) {
	return page.evaluate(async (name) => {
		const start = performance.now();
		const store = await window.blankTools.open(name);
		const pages = await store.loadScope('anonymous');
		const read = performance.now() - start;
		const lastKey = Math.max(...pages.flatMap((page) => page.updates.map(({ key }) => key)));
		const back = performance.now();
		await store.loadScope('anonymous', lastKey);
		const again = performance.now() - back;
		const { meta } = pages[0]!;
		const scope = `bench-${name}`;
		const update = new Uint8Array(24);
		await store.addLocalUpdate(scope, meta.id, update, { ...meta, scope });
		const saves: number[] = [];
		for (let index = 0; index < 100; index += 1) {
			const from = performance.now();
			await store.addLocalUpdate(scope, meta.id, update);
			saves.push(performance.now() - from);
		}
		await store.deleteScope(scope);
		return { read, again, save: saves.sort((a, b) => a - b)[50]! };
	}, kind);
}

test('start-up', async () => {
	test.setTimeout(300_000);
	const startup: string[] = [];
	const stores: string[] = [];
	for (const count of [1, 200]) {
		const directory = await emptyDataDirectory();
		try {
			let app = await startApp(directory);
			await seed(app, count);
			await app.close();
			// The first start after that keeps the picture that later ones show at once.
			app = await startApp(directory);
			await editorOf(app.page).getByText('quick brown').first().waitFor();
			await app.page.waitForTimeout(1000);
			await app.close();

			const times: Awaited<ReturnType<typeof timesOf>>[] = [];
			const resumes: number[] = [];
			const store = { sqlite: [], indexedDb: [] } as Record<
				StoreKind,
				Awaited<ReturnType<typeof timeStore>>[]
			>;
			for (let index = 0; index < LAUNCHES; index += 1) {
				app = await startApp(directory);
				times.push(await timesOf(app));
				await addPageTools(app.page);
				// Whichever goes first pays for warming up, so they take turns.
				const order: StoreKind[] = index % 2 ? ['sqlite', 'indexedDb'] : ['indexedDb', 'sqlite'];
				for (const kind of order) store[kind].push(await timeStore(app, kind));
				resumes.push(await timeResume(app, directory));
				await app.close();
			}
			const pages = `${count} ${count === 1 ? 'page' : 'pages'}`;
			const column = (key: keyof (typeof times)[number]) => show(times.map((time) => time[key]));
			startup.push(
				`| ${pages} | ${column('webView')} | ${column('paint')} | ${column('page')} | ${column('read')} | ${show(resumes)} |`
			);
			for (const kind of ['sqlite', 'indexedDb'] as const) {
				stores.push(
					`| ${pages} | ${kind} | ${show(
						store[kind].map(({ read }) => read),
						1
					)} | ${show(
						store[kind].map(({ again }) => again),
						1
					)} | ${show(
						store[kind].map(({ save }) => save),
						2
					)} |`
				);
			}
		} finally {
			await removeDataDirectory(directory).catch(() => {});
		}
	}
	const report = [
		`Milliseconds, median of ${LAUNCHES} starts (fastest to slowest).`,
		'',
		'| On the device | Web view runs | First paint | Page on screen | All pages read | Back from minimized |',
		'| --- | --- | --- | --- | --- | --- |',
		...startup,
		'',
		'| On the device | Store | Open and read all | Read what is new | Save one edit |',
		'| --- | --- | --- | --- | --- |',
		...stores,
		''
	].join('\n');
	console.log(report);
	if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
});
