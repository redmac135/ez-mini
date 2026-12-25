import { spawn, spawnSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page } from 'playwright/test';
import { FakeServer, accountA } from '../e2e/support/fake-server';
import { BINARY, editorOf, test } from './app';
import { startFakeApi } from './fake-api';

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
	await editorOf(app.page).pressSequentially('Still here');
	await expect
		.poll(() =>
			readFile(join(dataDirectory, 'blank.db-wal')).then((log) => log.includes('Still here'))
		)
		.toBe(true);
	await app.kill();
	expect(await readdir(dataDirectory)).toContain('web-view');
	const elsewhere = `${dataDirectory}-moved`;
	expect(spawnSync('cmd', ['/c', 'move', join(dataDirectory, 'web-view'), elsewhere]).status).toBe(
		0
	);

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
	expect(await app.page.evaluate(() => Reflect.get(window, '__BLANK_THEME__') as string)).toBe(
		'dark'
	);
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
	const second = spawn(BINARY, [], { env: { ...process.env, BLANK_DATA_DIR: dataDirectory } });
	const code = await new Promise((done) => second.once('exit', done));
	expect(code).toBe(0);
	expect(app.process.exitCode).toBeNull();
	await expect(editorOf(app.page)).toHaveText('One window');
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
		// A provider's page has nowhere to return to, so only email is offered.
		await expect(page.getByLabel('Other sign-in options')).toHaveCount(0);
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

const USER32 = `
Add-Type -Namespace Test -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool repaint);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, int[] sides);
'@
`;

function powershell(script: string) {
	const result = spawnSync('powershell', ['-NoProfile', '-Command', USER32 + script], {
		encoding: 'utf8'
	});
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout.trim();
}

function moveWindow(pid: number, to: { x: number; y: number; width: number; height: number }) {
	powershell(
		`[void][Test.User32]::MoveWindow((Get-Process -Id ${pid}).MainWindowHandle, ${to.x}, ${to.y}, ${to.width}, ${to.height}, $true)`
	);
}

/** Left, top, width and height of the app's window on the screen. */
function windowOf(pid: number) {
	const [left, top, right, bottom] = powershell(
		`$sides = New-Object int[] 4; [void][Test.User32]::GetWindowRect((Get-Process -Id ${pid}).MainWindowHandle, $sides); $sides -join ' '`
	)
		.split(' ')
		.map(Number);
	return [left, top, right! - left!, bottom! - top!];
}
