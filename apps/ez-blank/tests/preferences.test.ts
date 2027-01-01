import test from 'node:test';
import assert from 'node:assert/strict';
import {
	cycleCountVisibility,
	cycleFont,
	getCountVisibilityLabel,
	normalizePreferences,
	shownFont
} from '../src/lib/editor/core/preferences.ts';

test('normalizePreferences falls back to safe defaults', () => {
	assert.deepEqual(normalizePreferences(null), {
		themeMode: 'light',
		spellcheckEnabled: true,
		countVisibility: 'auto',
		font: 'sans',
		vimMode: false
	});
});

test('normalizePreferences keeps valid saved values', () => {
	assert.deepEqual(
		normalizePreferences({
			themeMode: 'dark',
			spellcheckEnabled: false,
			countVisibility: 'pinned',
			font: 'serif',
			vimMode: true,
			keybindings: { search: 'Mod+J' }
		}),
		{
			themeMode: 'dark',
			spellcheckEnabled: false,
			countVisibility: 'pinned',
			font: 'serif',
			vimMode: true
		}
	);
});

test('cycleCountVisibility rotates pinned, toolbar, hidden states', () => {
	assert.equal(cycleCountVisibility('pinned'), 'auto');
	assert.equal(cycleCountVisibility('auto'), 'hidden');
	assert.equal(cycleCountVisibility('hidden'), 'pinned');
});

test('getCountVisibilityLabel uses concise menu labels', () => {
	assert.equal(getCountVisibilityLabel('pinned'), 'Count pinned');
	assert.equal(getCountVisibilityLabel('auto'), 'Count shown');
	assert.equal(getCountVisibilityLabel('hidden'), 'Count hidden');
});

test('a font this version does not know falls back to sans', () => {
	assert.equal(normalizePreferences({ font: 'comic' }).font, 'sans');
});

test('cycleFont rotates sans, serif, mono', () => {
	assert.deepEqual((['sans', 'serif', 'mono'] as const).map(cycleFont), ['serif', 'mono', 'sans']);
});

test('Vim mode shows monospace and leaves the chosen font as it was', () => {
	const chosen = normalizePreferences({ font: 'serif' });
	assert.equal(shownFont(chosen), 'serif');
	const withVim = { ...chosen, vimMode: true };
	assert.equal(shownFont(withVim), 'mono');
	assert.equal(shownFont({ ...withVim, vimMode: false }), 'serif');
});
