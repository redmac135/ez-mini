import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

test('app shell includes manifest and favicon links', async () => {
	const source = await readFile(resolve('src/app.html'), 'utf8');

	assert.match(source, /manifest\.webmanifest/);
	assert.match(source, /apple-touch-icon\.png/);
	assert.match(source, /favicon-32x32\.png/);
	assert.match(source, /favicon-16x16\.png/);
});

test('settings theme toggle does not close the floating menu', async () => {
	const source = await readFile(resolve('src/routes/+page.svelte'), 'utf8');
	const toggleThemeBody = source.match(/async function toggleTheme\(\) \{(?<body>[\s\S]*?)\n\t\}/)
		?.groups?.body;

	assert.ok(toggleThemeBody);
	assert.doesNotMatch(toggleThemeBody, /settingsMenuOpen\s*=\s*false/);
});
