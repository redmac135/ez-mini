import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page } from 'playwright/test';
import { FakeServer, accountA } from '../e2e/support/fake-server';
import { editorOf, startAgain, test } from './app';
import { clickSideButton, moveWindow, pressAltArrow, windowOf } from './windows';
import { startFakeApi } from './fake-api';
import { addPageTools } from './page-tools';

const NOTHING = { BLANK_API_URL: 'http://127.0.0.1:9/v1' };

test('a note typed right before closing is there at the next start, with no network', async ({
	start
}) => {
	let app = await start(NOTHING);
	await expect(editorOf(app.page)).toBeFocused();
	await editorOf(app.page).pressSequentially('Written just before closing');
	await app.close();

	app = await start(NOTHING);
	await expect(editorOf(app.page)).toHaveText('Written just before closing');
	// Not only the picture of it: it is an ordinary page that can go on.
	await editorOf(app.page).press('End');
	await editorOf(app.page).pressSequentially(', and after');
	await app.close();
	app = await start(NOTHING);
	await expect(editorOf(app.page)).toHaveText('Written just before closing, and after');
});

test('a saved note outlives the app being killed and its web view files being lost', async ({
	start,
	dataDirectory
}) => {
	let app = await start(NOTHING);
	// In one go, so the words stand together in the file.
	await expect(editorOf(app.page)).toBeFocused();
	await app.page.keyboard.insertText('Still here');
	await expect
		.poll(() =>
			readFile(join(dataDirectory, 'blank.db-wal')).then((log) => log.includes('Still here'))
		)
		.toBe(true);
	await app.kill();
	expect(await readdir(dataDirectory)).toContain('web-view');
	const elsewhere = `${dataDirectory}-moved`;
	// WebView2's own processes can hold files in the folder for a moment after they stop answering.
	await expect
		.poll(() => spawnSync('cmd', ['/c', 'move', join(dataDirectory, 'web-view'), elsewhere]).status)
		.toBe(0);

	app = await start(NOTHING);
	await expect(editorOf(app.page)).toHaveText('Still here');
});

test('a damaged file is said to be unreadable, and is not written over', async ({
	start,
	dataDirectory
}) => {
	const file = join(dataDirectory, 'blank.db');
	const damaged = 'This is not a database. '.repeat(200);
	await writeFile(file, damaged);
	const { page } = await start(NOTHING);
	await expect(page.getByRole('alert')).toContainText("Couldn't read your saved pages");
	await expect(editorOf(page)).toHaveAttribute('aria-readonly', 'true');
	expect(await readFile(file, 'utf8')).toBe(damaged);
});

test('the next start is in the chosen theme from its first paint', async ({ start }) => {
	let app = await start(NOTHING);
	await openSettings(app.page);
	await app.page.getByRole('button', { name: 'Dark mode' }).click();
	await expect(app.page.locator('body')).toHaveAttribute('data-theme', 'dark');
	await app.close();

	app = await start(NOTHING);
	await expect(app.page.locator('body')).toHaveAttribute('data-theme', 'dark');
	expect(await app.page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
		'rgb(18, 19, 20)'
	);
});

test('the window opens where it was left', async ({ start }) => {
	let app = await start(NOTHING);
	moveWindow(app.process.pid!, { x: 60, y: 40, width: 640, height: 480 });
	await expect.poll(() => windowOf(app.process.pid!)).toEqual([60, 40, 640, 480]);
	await app.close();
	app = await start(NOTHING);
	await expect.poll(() => windowOf(app.process.pid!)).toEqual([60, 40, 640, 480]);
});

test('starting Blank again brings the running one forward instead', async ({
	start,
	dataDirectory
}) => {
	const app = await start(NOTHING);
	await editorOf(app.page).pressSequentially('One window');
	expect(await startAgain(dataDirectory)).toBe(0);
	expect(app.process.exitCode).toBeNull();
	await expect(editorOf(app.page)).toHaveText('One window');
});

test('Alt+arrow keys and the side buttons of a mouse go back and forward between pages', async ({
	start
}) => {
	const { page, process } = await start(NOTHING);
	const pid = process.pid!;
	await expect(editorOf(page)).toBeFocused();
	await page.keyboard.insertText('First');
	await page.keyboard.press('Control+Shift+N');
	await expect(editorOf(page)).toHaveText('');
	await page.keyboard.insertText('Second');
	await expect(editorOf(page)).toHaveText('Second');

	pressAltArrow(pid, 'left');
	await expect(editorOf(page)).toHaveText('First');
	pressAltArrow(pid, 'right');
	await expect(editorOf(page)).toHaveText('Second');
	clickSideButton(pid, 'back');
	await expect(editorOf(page)).toHaveText('First');
	clickSideButton(pid, 'forward');
	await expect(editorOf(page)).toHaveText('Second');
});

test('signing in with an emailed code syncs both ways, and lasts', async ({
	start,
	dataDirectory
}) => {
	const server = new FakeServer();
	server.register(accountA);
	const pageId = '11111111-1111-4111-8111-111111111111';
	server.addPage(accountA, pageId, 'From another device');
	const api = await startFakeApi(server, accountA);
	try {
		const environment = { BLANK_API_URL: api.url };
		let { page, close } = await start(environment);
		await openSettings(page);
		await page.getByRole('button', { name: 'Login' }).click();
		await page.getByPlaceholder('you@example.com').fill(accountA.email);
		await page.getByRole('button', { name: 'Send Email' }).click();
		await page.getByLabel('8-digit verification code').fill('12345678');

		await expect(editorOf(page)).toHaveText('From another device');
		await editorOf(page).press('End');
		await editorOf(page).pressSequentially(', and from Windows');
		await expect
			.poll(() => server.text(pageId), { timeout: 15_000 })
			.toBe('From another device, and from Windows');

		// The page itself never sees the sign-in, and the API is not told it is a website.
		expect(await page.evaluate(() => document.cookie)).toBe('');
		expect([...api.origins]).toEqual([undefined]);
		expect([...api.agents]).toEqual([expect.stringMatching(/^Blank\/\d+\.\d+\.\d+$/)]);
		await close();

		// Changed elsewhere while closed; the same sign-in brings it.
		server.editAs(pageId, 0, 'Hello. ');
		({ page, close } = await start(environment));
		await expect(editorOf(page)).toHaveText('Hello. From another device, and from Windows');
		expect(api.devices.size).toBe(1);
		await close();
		expect(await readdir(dataDirectory)).toContain('sign-in.json');
	} finally {
		await api.stop();
	}
});

test('a link opens in the browser, and Blank stays where it is', async ({ start }) => {
	const { page } = await start(NOTHING);
	let opened!: (browser: string | undefined) => void;
	const request = new Promise((done) => (opened = done));
	const site = createServer((message, response) => {
		if (message.url === '/linked') opened(message.headers['user-agent']);
		response.end('Hello');
	});
	await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
	try {
		const { port } = site.address() as AddressInfo;
		await expect(editorOf(page)).toBeFocused();
		await page.keyboard.insertText(`[A site](http://127.0.0.1:${port}/linked)`);
		await page.keyboard.press('Control+e');
		await page.getByRole('link', { name: 'A site' }).click();
		expect(await request).toContain('Mozilla/');
		await expect(page.getByRole('link', { name: 'A site' })).toBeVisible();
		expect(page.context().pages()).toHaveLength(1);
	} finally {
		site.closeAllConnections();
		site.close();
	}
});

test('signing in with a provider happens in the browser and ends in Blank, with its pages', async ({
	start
}) => {
	const server = new FakeServer();
	server.register(accountA);
	server.addPage(accountA, '22222222-2222-4222-8222-222222222222', 'From the account');
	const api = await startFakeApi(server, accountA);
	try {
		const { page } = await start({ BLANK_API_URL: api.url });
		await editorOf(page).pressSequentially('Written before signing in');
		await openSettings(page);
		await page.getByRole('button', { name: 'Login' }).click();

		api.refuse(true);
		await page.getByRole('button', { name: 'GitHub' }).click();
		await expect(page.getByText('Sign-in was cancelled.')).toBeVisible();
		api.refuse(false);
		await page.getByRole('button', { name: 'Google' }).click();
		await expect(editorOf(page)).toHaveText('From the account');
		await expect(page.getByText('Add local data to this account?')).toBeVisible();
		await page.getByRole('button', { name: 'No', exact: true }).click();

		// The provider was shown by a browser, and the app itself stayed on its page.
		expect(api.browsers).toHaveLength(2);
		for (const browser of api.browsers) expect(browser).toContain('Mozilla/');
		expect(page.context().pages()).toHaveLength(1);
		expect(new URL(page.url()).hostname).toBe('tauri.localhost');
		// What was written before stays on this computer, outside the account.
		await addPageTools(page);
		expect(
			await page.evaluate(async () => {
				const store = await window.blankTools.open('sqlite');
				return (await store.listPages('anonymous')).length;
			})
		).toBe(1);
	} finally {
		await api.stop();
	}
});

test('the page can reach nothing but the app itself and its own commands', async ({ start }) => {
	const { page } = await start(NOTHING);
	const blocked = await page.evaluate(async () => {
		const attempt = (work: () => Promise<unknown>) =>
			work().then(
				() => 'allowed',
				() => 'refused'
			);
		const invoke = (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof fetch } })
			.__TAURI_INTERNALS__.invoke as unknown as (name: string, args?: object) => Promise<unknown>;
		return {
			website: await attempt(() => fetch('https://example.com', { mode: 'no-cors' })),
			window: await attempt(() => invoke('plugin:window|set_title', { value: 'x' })),
			events: await attempt(() => invoke('plugin:event|emit', { event: 'x' }))
		};
	});
	expect(blocked).toEqual({ website: 'refused', window: 'refused', events: 'refused' });
});

async function openSettings(page: Page) {
	await expect(async () => {
		await page.mouse.move(400, 20);
		await page.mouse.move(380, 10);
		await page.getByRole('button', { name: 'Open editor settings' }).click({ timeout: 1000 });
	}).toPass();
}
