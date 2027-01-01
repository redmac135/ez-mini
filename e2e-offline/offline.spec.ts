import { expect, test as base, type BrowserContext, type Page } from 'playwright/test';
import { apis, type Api } from './api';
import { ApiServer } from './api-server';
import { APPS } from './apps';
import { Site, type Version } from './site';

// Every app opens and works with no connection after one visit, and a new version replaces the one
// before it whole, without losing anything or reloading a tab in use. docs/offline-and-updates.md

/** The apps with monospace text. The rest is in the device's own font. */
const MONOSPACE = ['blank', 'journey', 'distance'];

interface World {
	api: Api;
	/** Puts the app's website up. */
	host(app: string, version: Version): Promise<Site>;
	/** Takes the connection away, or brings it back. */
	offline(away: boolean): Promise<void>;
}

const test = base.extend<{ app: string; world: World }>({
	app: ['', { option: true }],
	world: async ({ context, app, browserName }, use) => {
		const api = apis[app]!();
		const server = browserName === 'webkit' ? new ApiServer() : null;
		await server?.start();
		const outside: string[] = [];
		const sites: Site[] = [];
		let away = false;
		let ownFilesOnly = true;
		await context.route(
			(url) => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
			(route) => {
				outside.push(route.request().url());
				return route.abort();
			}
		);
		await api.attach(server?.standIn(context) ?? context);
		await context.route('http://localhost:1350/**', (route) => {
			if (away) return route.abort('internetdisconnected');
			return server ? route.continue() : route.fallback();
		});
		await use({
			api,
			async host(name, version) {
				const site = new Site(name, version);
				// Up to v0.2.24, some apps loaded their font from Google.
				if (version === 'released') ownFilesOnly = false;
				await site.start();
				sites.push(site);
				return site;
			},
			async offline(next) {
				away = next;
				for (const site of sites) await (next ? site.stop() : site.start());
				if (server) await (next ? server.stop() : server.start());
				await context.setOffline(next);
			}
		});
		for (const site of sites) await site.stop();
		await server?.stop();
		if (ownFilesOnly) expect(outside, 'an app asks no other server for anything').toEqual([]);
	}
});

const versionOf = (page: Page) => page.locator('html').getAttribute('data-version');

/** Waits until the version the site has now is on the device and in charge. */
async function installed(page: Page, site: Site) {
	await expect
		.poll(() => page.evaluate(() => caches.keys()), { timeout: 30_000 })
		.toEqual([site.cacheName(site.version)]);
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
	await expect
		.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
		.toBe('activated');
}

/** Looks for a new version, as the browser does by itself when a page is opened. */
async function lookForUpdate(page: Page) {
	await page.evaluate(async () => {
		await (await navigator.serviceWorker.getRegistration())?.update();
	});
}

async function mark(page: Page) {
	await page.evaluate(() => ((window as unknown as { marked: boolean }).marked = true));
}
const isMarked = (page: Page) =>
	page.evaluate(() => (window as unknown as { marked?: boolean }).marked === true);

async function open(context: BrowserContext, address: string) {
	const page = await context.newPage();
	await page.goto(address);
	return page;
}

for (const [app, steps] of Object.entries(APPS)) {
	test.describe(app, () => {
		test.use({ app });

		test('opens offline after one visit, and an edit made offline syncs later', async ({
			context,
			world
		}) => {
			world.api.add('Fromserver');
			const site = await world.host(app, 'this');
			const visit = await open(context, site.url);
			await steps.shows(visit, 'Fromserver');
			await installed(visit, site);
			await visit.close();

			await world.offline(true);
			const page = await open(context, site.url);
			await steps.shows(page, 'Fromserver');
			if (MONOSPACE.includes(app)) {
				const fonts = await page.evaluate(() => document.fonts.load('16px "Roboto Mono"'));
				expect(fonts.length, 'its own font is on the device').toBeGreaterThan(0);
			}
			await steps.write(page, 'Writtenoffline');
			await page.reload();
			await steps.shows(page, 'Writtenoffline');
			expect(world.api.has('Writtenoffline')).toBe(false);

			await world.offline(false);
			await expect.poll(() => world.api.has('Writtenoffline'), { timeout: 30_000 }).toBe(true);
		});

		test('a tab on the released version comes to this one with everything it had', async ({
			context,
			world
		}) => {
			world.api.add('Fromserver');
			const site = await world.host(app, 'released');
			const page = await open(context, site.url);
			await steps.shows(page, 'Fromserver');
			const hadWorker = await page.evaluate(async () => {
				if (!(await navigator.serviceWorker.getRegistration())) return false;
				await navigator.serviceWorker.ready;
				return true;
			});
			if (hadWorker) await installed(page, site);
			const hidden = await open(context, `${site.url}/?hidden`);
			await mark(page);
			await mark(hidden);

			site.version = 'this';
			if (hadWorker) {
				await lookForUpdate(page);
				await installed(page, site);
				await page.waitForTimeout(4000);
			}
			expect(await isMarked(page), 'the tab in use is not reloaded').toBe(true);

			await page.reload();
			await steps.shows(page, 'Fromserver');
			expect(await versionOf(page)).toBe('this');
			await installed(page, site);

			await world.offline(true);
			const later = await open(context, site.url);
			await steps.shows(later, 'Fromserver');
			expect(await versionOf(later)).toBe('this');
		});

		test('a new version waits for Reload in a tab in use, and comes to a hidden one by itself', async ({
			context,
			world
		}) => {
			world.api.add('Fromserver');
			const site = await world.host(app, 'this');
			const page = await open(context, site.url);
			await steps.shows(page, 'Fromserver');
			await installed(page, site);
			await expect(page.getByText('A newer version of the app is available.')).toHaveCount(0);
			const hidden = await open(context, `${site.url}/?hidden`);
			await steps.shows(hidden, 'Fromserver');
			const busy = await open(context, `${site.url}/?hidden`);
			await steps.shows(busy, 'Fromserver');
			await steps.begin?.(busy, 'Halfwritten');
			await page.bringToFront();
			await steps.write(page, 'Justwritten');
			for (const tab of [page, hidden, busy]) await mark(tab);

			site.version = 'next';
			site.requests = [];
			await lookForUpdate(page);
			await installed(page, site);
			expect(
				site.requests.filter((path) => path.startsWith('/_app/immutable/')),
				'files that did not change are not downloaded again'
			).toEqual([]);

			const notice = page
				.getByRole('status')
				.filter({ hasText: 'A newer version of the app is available.' });
			await expect(notice).toBeVisible();
			await expect.poll(() => versionOf(hidden).catch(() => null)).toBe('next');
			await steps.shows(hidden, 'Fromserver');
			expect(await isMarked(page), 'the tab in use is not reloaded').toBe(true);
			if (steps.begin) {
				await page.waitForTimeout(3000);
				expect(await isMarked(busy), 'a tab with something unsaved is not reloaded').toBe(true);
				await steps.stillWriting!(busy, 'Halfwritten');
				// Nor by its own button, until that is saved or closed.
				await busy.getByRole('button', { name: 'Reload' }).click();
				await expect(busy.getByText("Something here isn't saved yet.")).toBeVisible();
				expect(await isMarked(busy)).toBe(true);
			}

			await notice.getByRole('button', { name: 'Reload' }).click();
			await expect.poll(() => versionOf(page).catch(() => null)).toBe('next');
			await steps.shows(page, 'Justwritten');
			await expect(notice).toHaveCount(0);
		});

		test('a version that can not be stored whole leaves the one before in place', async ({
			context,
			world
		}) => {
			world.api.add('Fromserver');
			const site = await world.host(app, 'this');
			const page = await open(context, site.url);
			await steps.shows(page, 'Fromserver');
			await installed(page, site);

			site.version = 'next';
			site.missing.add('/favicon-32x32.png');
			await lookForUpdate(page).catch(() => {});
			await expect
				.poll(() =>
					page.evaluate(async () => {
						const registration = await navigator.serviceWorker.getRegistration();
						return Boolean(registration!.installing ?? registration!.waiting);
					})
				)
				.toBe(false);
			await world.offline(true);
			await page.reload();
			await steps.shows(page, 'Fromserver');
			expect(await versionOf(page)).toBe('this');

			await world.offline(false);
			site.missing.clear();
			await lookForUpdate(page);
			await installed(page, site);
		});
	});
}
