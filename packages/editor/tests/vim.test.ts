import test from 'node:test';
import assert from 'node:assert/strict';
import { createVimState, handleVimKey, type VimState } from '../src/basic/vim.ts';

// Issue #53: a Vim mode for the editor. Each test types keys into a small text and checks
// the text and caret the editor would show.

interface Run {
	text: string;
	cursor: number;
	vim: VimState;
	commands: string[];
	actions: string[];
}

/** Types keys in Vim. `|` in the text marks the caret. Names in angle brackets are keys. */
function type(start: string, keys: string, mode: VimState['mode'] = 'normal'): Run {
	let text = start.replace('|', '');
	let selection = { start: start.indexOf('|'), end: start.indexOf('|') };
	let vim = createVimState(mode);
	const commands: string[] = [];
	const actions: string[] = [];
	for (const key of keys.match(/<[^>]+>|./gsu) ?? []) {
		const name = key.startsWith('<') ? key.slice(1, -1) : key;
		const ctrl = name.startsWith('C-');
		const result = handleVimKey(
			vim,
			{ key: ctrl ? name.slice(2) : name, ctrlKey: ctrl },
			text,
			selection
		);
		vim = result.vim;
		if (result.change) {
			text = result.change.text;
			selection = { start: result.change.start, end: result.change.end };
		}
		if (result.select) selection = result.select;
		if (result.command) commands.push(result.command);
		if (result.action) actions.push(result.action);
		if (!result.consumed && name.length === 1 && vim.mode === 'insert') {
			text = text.slice(0, selection.start) + name + text.slice(selection.end);
			selection = { start: selection.start + 1, end: selection.start + 1 };
		}
	}
	const cursor = vim.mode === 'visual' || vim.mode === 'visual-line' ? vim.head : selection.start;
	return { text, cursor, vim, commands, actions };
}

const shown = (run: Run) => run.text.slice(0, run.cursor) + '|' + run.text.slice(run.cursor);

test('motions move the caret and never type', () => {
	assert.equal(shown(type('|hello world', 'w')), 'hello |world');
	assert.equal(shown(type('|hello world', 'e')), 'hell|o world');
	assert.equal(shown(type('hello |world', 'b')), '|hello world');
	assert.equal(shown(type('|hello world', '$')), 'hello worl|d');
	assert.equal(shown(type('  hel|lo', '^')), '  |hello');
	assert.equal(shown(type('  hel|lo', '0')), '|  hello');
	assert.equal(shown(type('|abc', 'lll')), 'ab|c', 'l stops at the last character');
	assert.equal(shown(type('|abc', 'zq!')), '|abc', 'other keys type nothing');
	assert.equal(shown(type('|one\ntwo\nthree', 'jj')), 'one\ntwo\n|three');
	assert.equal(shown(type('one\ntwo\nth|ree', 'gg')), '|one\ntwo\nthree');
	assert.equal(shown(type('|one\ntwo\nthree', 'G')), 'one\ntwo\n|three');
	assert.equal(shown(type('|one\ntwo\nthree', '2G')), 'one\n|two\nthree');
	assert.equal(shown(type('|a b c d', '3w')), 'a b c |d');
	assert.equal(shown(type('long |line\nab\nlong line', 'jj')), 'long line\nab\nlong |line');
});

test('insert, append and open lines, then Escape back', () => {
	assert.equal(shown(type('|ac', 'lib<Escape>')), 'a|bc');
	assert.equal(shown(type('|ab', 'ax<Escape>')), 'a|xb');
	assert.equal(shown(type('a|b', 'Ax<Escape>')), 'ab|x');
	assert.equal(shown(type('  a|b', 'Ix<Escape>')), '  |xab');
	assert.equal(shown(type('o|ne\ntwo', 'onew<Escape>')), 'one\nne|w\ntwo');
	assert.equal(shown(type('one\nt|wo', 'Onew<Escape>')), 'one\nne|w\ntwo');
	const run = type('|ab', 'i');
	assert.equal(run.vim.mode, 'insert');
});

test('delete, change and yank with motions and whole lines', () => {
	assert.equal(shown(type('|hello world', 'dw')), '|world');
	assert.equal(shown(type('|hello world', 'cwbye<Escape>')), 'by|e world');
	assert.equal(shown(type('hello |world', 'd$')), 'hello| ');
	assert.equal(shown(type('hel|lo', 'D')), 'he|l');
	assert.equal(shown(type('|abcdef', '3x')), '|def');
	assert.equal(shown(type('ab|c', 'X')), 'a|c');
	assert.equal(shown(type('one\nt|wo\nthree', 'dd')), 'one\n|three');
	assert.equal(shown(type('one\ntwo\nthr|ee', 'dd')), 'one\n|two');
	assert.equal(shown(type('o|ne\ntwo\nthree', '2dd')), '|three');
	assert.equal(shown(type('one\nt|wo\nthree', 'dj')), '|one');
	assert.equal(shown(type('  one|\ntwo', 'ccx<Escape>')), '  |x\ntwo');
	assert.equal(shown(type('|hello world', 'dwP')), 'hello| world');
});

test('put after and before, characterwise and linewise', () => {
	assert.equal(shown(type('|one\ntwo', 'yyjp')), 'one\ntwo\n|one');
	assert.equal(shown(type('one\n|two', 'yykP')), '|two\none\ntwo');
	assert.equal(shown(type('|ab', 'xp')), 'b|a');
	assert.equal(shown(type('|ab', 'yl2p')), 'aa|ab');
});

test('replace, join, toggle case, undo and redo', () => {
	assert.equal(shown(type('|abc', 'rx')), '|xbc');
	assert.equal(shown(type('|abc', '2rx')), 'x|xc');
	assert.equal(shown(type('|one\n   two', 'J')), 'one| two');
	assert.equal(shown(type('|abc', '~~')), 'AB|c');
	assert.deepEqual(type('|a', 'u<C-r>').actions, ['undo', 'redo']);
});

test('visual mode selects, deletes and yanks', () => {
	assert.equal(shown(type('|hello world', 'vlld')), '|lo world');
	assert.equal(shown(type('|hello world', 'veyP')), 'hell|ohello world');
	assert.equal(shown(type('one\nt|wo\nthree', 'Vd')), 'one\n|three');
	assert.equal(shown(type('one\nt|wo\nthree', 'Vjd')), '|one');
	const run = type('|hello', 'vl');
	assert.equal(run.vim.mode, 'visual');
	assert.equal(type('|hello', 'vl<Escape>').vim.mode, 'normal');
});

test(': commands write, quit and go to a line', () => {
	assert.deepEqual(type('|a', ':w<Enter>').commands, ['write']);
	assert.deepEqual(type('|a', ':wq<Enter>').commands, ['write']);
	assert.deepEqual(type('|a', ':q<Enter>').commands, ['quit']);
	assert.equal(shown(type('|one\ntwo\n  three', ':3<Enter>')), 'one\ntwo\n  |three');
	assert.equal(type('|a', ':w<Escape>').commands.length, 0);
	assert.equal(type('|a', ':').vim.commandLine, '');
});

test('app shortcuts and arrows pass through', () => {
	const vim = createVimState();
	const selection = { start: 0, end: 0 };
	assert.equal(handleVimKey(vim, { key: 's', ctrlKey: true }, 'a', selection).consumed, false);
	assert.equal(handleVimKey(vim, { key: 'k', metaKey: true }, 'a', selection).consumed, false);
	assert.equal(handleVimKey(vim, { key: 'ArrowLeft' }, 'a', selection).consumed, false);
	const insert = createVimState('insert');
	assert.equal(handleVimKey(insert, { key: 'x' }, 'a', selection).consumed, false);
});
