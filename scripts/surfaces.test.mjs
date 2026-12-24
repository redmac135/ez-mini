import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function read(path) {
	return readFile(new URL(`../${path}`, import.meta.url), 'utf8');
}

test('the panel surface is opaque in every theme block, so menus and drawers never show through', async () => {
	const colors = await read('packages/design/colors.css');
	const values = [...colors.matchAll(/--color-panel:\s*([^;]+);/g)].map((match) => match[1].trim());
	assert.ok(values.length >= 4, 'a panel value in each theme block');
	for (const value of values) assert.match(value, /^#[0-9a-f]{6}$/i, value);
});

test('journey uses the shared drawer and menu instead of its own', async () => {
	const page = await read('apps/ez-journey/src/routes/+page.svelte');
	const drawer = await read('apps/ez-journey/src/lib/JourneyDrawer.svelte');
	const dayChip = await read('apps/ez-journey/src/lib/JourneyDayChip.svelte');
	assert.match(drawer, /<Sidebar\b[^>]*\{open\}/);
	assert.match(page, /<JourneyDrawer\b[^>]*\bopen=\{drawerOpen\}/);
	assert.equal(page.includes('{#if drawerOpen}'), false);
	assert.match(dayChip, /<FloatingMenu\b/);
	assert.equal(dayChip.includes('day-scrim'), false);
});
