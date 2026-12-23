import test from 'node:test';
import assert from 'node:assert/strict';
import { createVimState, type VimState } from '../src/basic/vim.ts';
import {
	clipboardText,
	handleVimInput,
	registerFromClipboard,
	vimStatusLabel
} from '../src/basic/vim-input.ts';

// Issue #53, second round: macros, `.` and the clipboard. `|` marks the caret; names in
// angle brackets are keys. Keys insert mode leaves to the browser are typed as it would.

function type(start: string, keys: string, initial: VimState = createVimState('normal')) {
	let text = start.replace('|', '');
	let selection = { start: start.indexOf('|'), end: start.indexOf('|') };
	let vim = initial;
	for (const key of keys.match(/<[^>]+>|./gsu) ?? []) {
		const name = key.startsWith('<') ? key.slice(1, -1) : key;
		const result = handleVimInput(vim, { key: name }, text, selection);
		vim = result.vim;
		if (result.change) {
			text = result.change.text;
			selection = { start: result.change.start, end: result.change.end };
		} else if (result.select) selection = result.select;
		if (!result.consumed && vim.mode === 'insert' && name.length === 1) {
			text = text.slice(0, selection.start) + name + text.slice(selection.end);
			selection = { start: selection.start + 1, end: selection.start + 1 };
		}
	}
	const shown = text.slice(0, selection.start) + '|' + text.slice(selection.start);
	return { text, shown, vim };
}

test('a macro records commands and typed text, and a count plays it again', () => {
	const run = type('|one\ntwo\nthree', 'qaA!<Escape>jq2@a');
	assert.equal(run.text, 'one!\ntwo!\nthree!');
	assert.equal(run.vim.recording, null);
	assert.deepEqual(
		run.vim.macros.a?.map((key) => key.key),
		['A', '!', 'Escape', 'j'],
		'the q that stops recording is left out'
	);
});

test('@@ plays the last macro again', () => {
	assert.equal(type('|a1\nb2\nc3\nd4', 'qaxjq@a@@').text, '1\n2\n3\nd4');
});

test('a macro that plays itself stops instead of running forever', () => {
	const run = type('|' + 'x'.repeat(50), 'qaxq' + 'qbx@bq' + '@b');
	assert.equal(run.text, '');
});

test('. repeats the last change, typed text included', () => {
	assert.equal(type('|foo bar baz', 'cwqux<Escape>w.').text, 'qux qux baz');
	assert.equal(type('|abcdef', 'x..').shown, '|def');
	assert.equal(type('|a\nb\nc\nd\ne', 'dd2.').text, 'd\ne', 'a count replaces the old one');
	assert.equal(type('|a\nb\nc\nd\ne', '2ddj.').text, 'c', 'moves are not changes');
	// Undo is applied by the editor, not here; what matters is that `.` still repeats x.
	assert.equal(type('|abc', 'xu.').text, 'c', 'undo is not a change either');
});

test('the corner shows a recording, and a register being picked', () => {
	assert.equal(vimStatusLabel(type('|x', 'q').vim), 'q');
	assert.equal(vimStatusLabel(type('|x', 'qa').vim), 'NORMAL recording @a');
	assert.equal(vimStatusLabel(type('|x', 'qai').vim), '-- INSERT -- recording @a');
	assert.equal(vimStatusLabel(type('|x', '3@').vim), '3@');
});

test('the clipboard is the register: lines stay lines, and other apps replace it', () => {
	const vim = createVimState('normal');
	const line = { ...vim, register: { text: 'one', linewise: true } };
	assert.equal(clipboardText(line.register), 'one\n');
	assert.equal(registerFromClipboard(line, 'one\n'), line, 'our own copy changes nothing');
	assert.deepEqual(registerFromClipboard(line, 'from mail').register, {
		text: 'from mail',
		linewise: false
	});
	assert.deepEqual(registerFromClipboard(vim, 'a\r\nb\r\n').register, {
		text: 'a\nb',
		linewise: true
	});
	assert.equal(registerFromClipboard(line, null), line);
	const pasted = type('|x', 'p', registerFromClipboard(vim, 'yz'));
	assert.equal(pasted.text, 'xyz');
});
