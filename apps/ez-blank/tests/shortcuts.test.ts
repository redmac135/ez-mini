import test from 'node:test';
import assert from 'node:assert/strict';
import { appShortcutFor } from '../src/lib/editor/shortcuts.ts';

const press = (
	key: string,
	mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}
) => ({
	key,
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	shiftKey: false,
	...mods
});

// Issue #49: Ctrl+S syncs, Ctrl+P opens the PDF export dialog.
test('Ctrl+S and Cmd+S sync', () => {
	assert.equal(appShortcutFor(press('s', { ctrlKey: true })), 'sync');
	assert.equal(appShortcutFor(press('S', { metaKey: true })), 'sync');
});

test('Ctrl+Shift+S still syncs', () => {
	assert.equal(appShortcutFor(press('S', { ctrlKey: true, shiftKey: true })), 'sync');
});

test('Ctrl+P and Cmd+P open the PDF export', () => {
	assert.equal(appShortcutFor(press('p', { ctrlKey: true })), 'export-pdf');
	assert.equal(appShortcutFor(press('P', { metaKey: true })), 'export-pdf');
});

test('plain letters, Alt chords and other keys are not shortcuts', () => {
	assert.equal(appShortcutFor(press('s')), null);
	assert.equal(appShortcutFor(press('p')), null);
	assert.equal(appShortcutFor(press('s', { ctrlKey: true, altKey: true })), null);
	assert.equal(appShortcutFor(press('p', { ctrlKey: true, shiftKey: true })), null);
	assert.equal(appShortcutFor(press('k', { ctrlKey: true })), null);
});
