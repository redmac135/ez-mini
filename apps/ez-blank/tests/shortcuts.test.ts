import test from 'node:test';
import assert from 'node:assert/strict';
import {
	DEFAULT_KEYBINDINGS,
	appShortcutFor,
	chordFor,
	describeChord,
	normalizeKeybindings,
	rebind
} from '../src/lib/editor/shortcuts.ts';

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
	assert.equal(appShortcutFor(press('j', { ctrlKey: true })), null);
});

// Issue #53: a Keyboard shortcuts page sets the bindings for Blank's own actions.
test('the default bindings cover search, the sidebar and a new page', () => {
	assert.equal(appShortcutFor(press('k', { ctrlKey: true })), 'search');
	assert.equal(appShortcutFor(press('\\', { metaKey: true })), 'toggle-pages');
	assert.equal(appShortcutFor(press('N', { ctrlKey: true, shiftKey: true })), 'new-page');
	assert.equal(chordFor(press('Shift', { ctrlKey: true, shiftKey: true })), null);
	assert.equal(chordFor(press('k')), null, 'a chord needs Ctrl or Cmd');
});

test('rebinding moves a chord, and Ctrl+Shift+S follows sync only while it is the default', () => {
	const bindings = rebind(DEFAULT_KEYBINDINGS, 'new-page', 'Mod+K');
	assert.equal(bindings.search, null, 'the chord leaves the action that had it');
	assert.equal(appShortcutFor(press('k', { ctrlKey: true }), bindings), 'new-page');
	const moved = rebind(DEFAULT_KEYBINDINGS, 'sync', 'Mod+Shift+Y');
	assert.equal(appShortcutFor(press('S', { ctrlKey: true, shiftKey: true }), moved), null);
	assert.equal(appShortcutFor(press('Y', { ctrlKey: true, shiftKey: true }), moved), 'sync');
});

test('saved bindings keep valid chords and fall back to defaults', () => {
	assert.deepEqual(normalizeKeybindings(null), DEFAULT_KEYBINDINGS);
	const saved = normalizeKeybindings({
		search: 'Mod+J',
		sync: null,
		'new-page': 'K',
		vim: 'Mod+V',
		extra: 'Mod+X'
	});
	assert.equal(saved.search, 'Mod+J');
	assert.equal(saved.sync, null);
	assert.equal(saved['new-page'], 'Mod+Shift+N', 'a chord without Ctrl or Cmd is dropped');
	assert.equal('vim' in saved, false, 'the old Vim shortcut is gone; Vim lives in settings');
	assert.equal(saved['export-pdf'], 'Mod+P');
	assert.equal(describeChord('Mod+Shift+K'), 'Ctrl+Shift+K');
	assert.equal(describeChord('Mod+K', true), '⌘K');
	assert.equal(describeChord(null), 'None');
});
