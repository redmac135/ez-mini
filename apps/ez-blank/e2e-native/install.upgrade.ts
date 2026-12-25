import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'playwright/test';
import { editorOf, startApp } from './app';
import { powershell } from './windows';

// The installer people download, over the first release (v0.2.23), which lived elsewhere: one Blank
// is left, in ez mini's folder, with its notes, shortcuts and entry in Windows' list of apps.
// BLANK_FIRST_SETUP is that release's installer, and BLANK_SETUP the new one.

const local = process.env.LOCALAPPDATA!;
const roaming = process.env.APPDATA!;
const PROGRAM = 'ez-blank-native.exe';
const FIRST = join(local, 'Blank');
const HOME = join(local, 'ez-mini', 'blank');
const DATA = join(local, 'ca.ethanzhao.blank');
const START_MENU = join(roaming, 'Microsoft/Windows/Start Menu/Programs/Blank.lnk');
const TASKBAR = join(
	roaming,
	'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar/Blank.lnk'
);
const { version } = JSON.parse(
	readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8')
) as { version: string };

test('the first release updates in place: one Blank, in the ez-mini folder, with its notes', async () => {
	test.skip(!process.env.CI, 'It installs and removes the Blank of whoever runs it.');
	const desktop = join(powershell(`[Environment]::GetFolderPath('Desktop')`), 'Blank.lnk');
	const shortcuts = [START_MENU, desktop, TASKBAR];

	install(process.env.BLANK_FIRST_SETUP!);
	expect(existsSync(join(FIRST, PROGRAM))).toBe(true);
	mkdirSync(join(TASKBAR, '..'), { recursive: true });
	copyFileSync(desktop, TASKBAR);

	// Updated while it is open, as people do.
	let app = await startApp(DATA, {}, join(FIRST, PROGRAM));
	await expect(editorOf(app.page)).toBeFocused();
	await editorOf(app.page).pressSequentially('Written in the first release');
	await app.page.waitForTimeout(1000);
	install(process.env.BLANK_SETUP!);
	await expect.poll(() => app.process.exitCode !== null || app.process.signalCode).toBeTruthy();

	expect(existsSync(FIRST)).toBe(false);
	expect(existsSync(join(HOME, PROGRAM))).toBe(true);
	expect(shortcuts.map(targetOf)).toEqual(
		shortcuts.map(() => ({ target: join(HOME, PROGRAM), folder: HOME }))
	);
	expect(installed()).toEqual([{ version, folder: `"${HOME}"` }]);

	app = await startApp(DATA, {}, join(HOME, PROGRAM));
	await expect(editorOf(app.page)).toHaveText('Written in the first release');
	await app.close();

	// The shortcut starts it, and a second install changes nothing.
	powershell(`Invoke-Item '${desktop}'`);
	await expect.poll(running).toBe(join(HOME, PROGRAM));
	install(process.env.BLANK_SETUP!);
	expect(installed()).toHaveLength(1);
	expect(existsSync(FIRST)).toBe(false);

	// Removing it leaves the notes, and nothing else.
	expect(spawnSync(join(HOME, 'uninstall.exe'), ['/S']).status).toBe(0);
	await expect.poll(() => existsSync(join(HOME, '..')), { timeout: 30_000 }).toBe(false);
	await expect.poll(installed).toEqual([]);
	expect([START_MENU, desktop].filter((shortcut) => existsSync(shortcut))).toEqual([]);
	expect(existsSync(join(DATA, 'blank.db'))).toBe(true);
});

function install(setup: string) {
	const { status, error } = spawnSync(resolve(setup), ['/S']);
	if (error) throw error;
	expect(status).toBe(0);
}

function targetOf(shortcut: string) {
	const [target, folder] = powershell(
		`$link = (New-Object -ComObject WScript.Shell).CreateShortcut('${shortcut}'); $link.TargetPath; $link.WorkingDirectory`
	).split(/\r?\n/);
	return { target, folder };
}

/** Every Blank in Windows' list of installed apps. */
function installed() {
	const list = powershell(
		`Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -eq 'Blank' | ForEach-Object { $_.DisplayVersion + '|' + $_.InstallLocation }`
	);
	return list
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => {
			const [version, folder] = line.split('|');
			return { version, folder };
		});
}

function running() {
	return powershell(
		`Get-Process ez-blank-native -ErrorAction SilentlyContinue | ForEach-Object Path`
	);
}
