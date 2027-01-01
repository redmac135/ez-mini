import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import * as Y from 'yjs';

if (process.platform !== 'linux') throw new Error('This smoke uses Linux WebKitWebDriver.');
const binary = resolve('src-tauri/target/debug/ez-blank-native');
await stat(binary);
const profile = await mkdtemp(join(tmpdir(), 'blank-tauri-webdriver-'));
const data = join(profile, 'blank');
const driver = spawn('tauri-driver', [], {
	env: {
		...process.env,
		BLANK_DATA_DIR: data,
		// Nothing answers there: a test never calls the live API.
		BLANK_API_URL: 'http://127.0.0.1:9/v1',
		XDG_DATA_HOME: join(profile, 'data'),
		XDG_CONFIG_HOME: join(profile, 'config'),
		XDG_CACHE_HOME: join(profile, 'cache')
	},
	stdio: 'inherit'
});
const exited = new Promise((resolve) => {
	driver.on('exit', resolve);
	driver.on('error', resolve);
});
const endpoint = 'http://127.0.0.1:4444';
let session;
async function request(path, method = 'GET', body) {
	const response = await fetch(endpoint + path, {
		method,
		...(body === undefined
			? {}
			: { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(30_000)
	});
	const data = await response.json();
	if (!response.ok || data.value?.error) throw new Error(JSON.stringify(data));
	return data.value;
}
/** Retries `check` until it is true, or equals `expected` when one is given. */
async function retry(check, description, expected) {
	const deadline = Date.now() + 30_000;
	let last;
	let seen;
	while (Date.now() < deadline) {
		try {
			seen = await check();
			if (expected === undefined ? seen : seen === expected) return seen;
		} catch (error) {
			last = error;
		}
		await sleep(250);
	}
	throw new Error('Timed out: ' + description + '. Last seen: ' + JSON.stringify(seen), {
		cause: last
	});
}
async function start() {
	const value = await request('/session', 'POST', {
		capabilities: { alwaysMatch: { browserName: 'wry', 'tauri:options': { application: binary } } }
	});
	assert(value.sessionId);
	session = '/session/' + value.sessionId;
}
async function stop() {
	if (!session) return;
	await request(session, 'DELETE');
	session = undefined;
}
async function execute(script, args = []) {
	return request(session + '/execute/sync', 'POST', { script, args });
}
/** The note's text as it is in the app's own file, read from outside the app. */
function storedText() {
	const db = new DatabaseSync(join(data, 'blank.db'), { readOnly: true });
	const doc = new Y.Doc();
	for (const { bytes } of db.prepare('SELECT bytes FROM updates ORDER BY key').all()) {
		Y.applyUpdate(doc, bytes);
	}
	db.close();
	const text = doc.getText('content').toString();
	doc.destroy();
	return text;
}
const sample = 'Native WebKit offline note';
const selector = '[role="textbox"][aria-label="Markdown editor"]';
/** innerText ends with a line break, which is the page's layout and not the note's. */
const showsNote = (when) =>
	retry(
		async () =>
			(await execute('return document.querySelector(arguments[0])?.innerText', [selector]))?.trim(),
		'the saved note ' + when,
		sample
	);
try {
	await retry(() => request('/status').then((value) => value.ready), 'driver ready');
	await start();
	await retry(() => execute('return !!document.querySelector(arguments[0])', [selector]), 'editor');
	const origin = await execute('return location.href');
	assert.match(origin, /^tauri:\/\/localhost/);
	assert.equal(await execute('return !!window.isSecureContext'), true);
	const element = await request(session + '/element', 'POST', {
		using: 'css selector',
		value: selector
	});
	const id = element['element-6066-11e4-a52e-4f735466cecf'];
	await request(session + '/element/' + id + '/click', 'POST', {});
	await request(session + '/element/' + id + '/value', 'POST', { text: sample });
	await retry(storedText, "the note in the app's file", sample);
	await request(session + '/refresh', 'POST', {});
	await showsNote('after the page reloads');
	// Automation gives the web view empty storage at each start, so this note can only have
	// come from the app's own file.
	await stop();
	await start();
	await showsNote('after the app starts again');
	assert.equal(storedText(), sample);
	console.log('The Linux app kept its note across a reload and a restart.');
} finally {
	await stop().catch(() => {});
	driver.kill();
	await exited;
	await rm(profile, { recursive: true, force: true });
}
