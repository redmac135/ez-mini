import test from 'node:test';
import assert from 'node:assert/strict';
import {
	applyDeleteBackward,
	applyDeleteForward,
	applyEnterKey,
	applyTabKey
} from '../../../packages/editor/src/basic/commands.ts';
import { LiveDocument } from '../../../packages/editor/src/basic/live-document.ts';

test('applyTabKey renumbers the whole ordered sublist when indenting a subset selection', () => {
	const source = '1. one\n2. two\n3. three';
	const start = source.indexOf('2. two');
	const end = source.length;

	const change = applyTabKey(source, { start, end }, false);

	assert.equal(change.text, '1. one\n    1. two\n    2. three');
	assert.equal(change.selectionStart, 7);
	assert.equal(change.selectionEnd, change.text.length);
});

test('applyTabKey renumbers following siblings when indenting a single ordered item', () => {
	const source = '1. one\n2. two\n3. three';
	const cursor = source.indexOf('2. two');

	const change = applyTabKey(source, { start: cursor, end: cursor }, false);

	assert.equal(change.text, '1. one\n    1. two\n2. three');
	assert.equal(change.selectionStart, cursor + 4);
	assert.equal(change.selectionEnd, cursor + 4);
});

test('applyTabKey renumbers the parent ordered list after indenting nested rows', () => {
	const source = '1. outer\n    1. a\n    2. b\n    3. c\n    4. d';
	const start = source.indexOf('    2. b');
	const end = source.indexOf('    3. c') + '    3. c'.length;

	const change = applyTabKey(source, { start, end }, false);

	assert.equal(change.text, '1. outer\n    1. a\n        1. b\n        2. c\n    2. d');
	assert.equal(change.selectionStart, start);
	assert.equal(change.selectionEnd, end + 8);
});

test('applyTabKey treats selection ends at the next line start as end-exclusive', () => {
	const source = '1. outer\n    1. a\n    2. b\n    3. c';
	const start = source.indexOf('    1. a');
	const end = source.indexOf('    3. c');

	const change = applyTabKey(source, { start, end }, false);

	assert.equal(change.text, '1. outer\n        1. a\n        2. b\n    1. c');
	assert.equal(change.selectionStart, start);
	assert.equal(change.selectionEnd, end + 7);
});

/** Presses Enter where `|` is, or over the text between two of them. */
function enter(source: string) {
	const start = source.indexOf('|');
	const end = Math.max(start, source.lastIndexOf('|') - 1);
	const live = new LiveDocument(source.replaceAll('|', ''));
	const change = applyEnterKey(live.text, { start, end }, live);
	assert.equal(change.selectionStart, change.selectionEnd);
	return change.text.slice(0, change.selectionStart) + '|' + change.text.slice(change.selectionEnd);
}

test('Enter in a quote starts the next line with its marks', () => {
	assert.equal(enter('> one|'), '> one\n> |');
	assert.equal(enter('> one |two'), '> one \n> |two');
	assert.equal(enter('> o|ne\n> tw|o'), '> o\n> |o');
	assert.equal(enter('>> one|'), '>> one\n>> |');
	assert.equal(enter('> > one|'), '> > one\n> > |');
});

test('Enter on an empty quote line leaves the quote', () => {
	assert.equal(enter('> one\n> |'), '> one\n|');
	assert.equal(enter('> one\n>|'), '> one\n|');
	assert.equal(enter('> one\n> |\n> two'), '> one\n|\n> two');
	assert.equal(enter('>> |'), '|');
});

test('Enter before the words of a quote opens a plain line above it', () => {
	assert.equal(enter('one\n|> two'), 'one\n\n|> two');
	assert.equal(enter('one\n>| two'), 'one\n\n>| two');
	assert.equal(enter('> |two'), '> \n> |two');
});

test('Enter leaves quote marks in code and in plain text alone', () => {
	assert.equal(enter('```\n> one|\n```'), '```\n> one\n|\n```');
	assert.equal(enter('>5 cats|'), '>5 cats\n|');
});

test('applyEnterKey inserts a list item and renumbers later ordered siblings', () => {
	const source = '1. one\n2. two\n3. three';
	const cursor = source.indexOf('2. two') + '2. two'.length;

	const change = applyEnterKey(source, { start: cursor, end: cursor });

	assert.equal(change.text, '1. one\n2. two\n3. \n4. three');
	assert.equal(change.selectionStart, '1. one\n2. two\n3. '.length);
	assert.equal(change.selectionEnd, change.selectionStart);
});

test('applyEnterKey preserves plain paragraphs without list normalization', () => {
	const source = 'alpha beta';
	const cursor = 5;

	const change = applyEnterKey(source, { start: cursor, end: cursor });

	assert.equal(change.text, 'alpha\n beta');
	assert.equal(change.selectionStart, 6);
	assert.equal(change.selectionEnd, 6);
});

test('applyEnterKey inserts a nested ordered item and renumbers only that nested list', () => {
	const source = '1. parent\n    1. child\n    2. sibling\n2. outer';
	const cursor = source.indexOf('1. child') + '1. child'.length;

	const change = applyEnterKey(source, { start: cursor, end: cursor });

	assert.equal(change.text, '1. parent\n    1. child\n    2. \n    3. sibling\n2. outer');
	assert.equal(change.selectionStart, '1. parent\n    1. child\n    2. '.length);
	assert.equal(change.selectionEnd, change.selectionStart);
});

test('applyEnterKey on an empty ordered item in the middle resets the lower list to 1', () => {
	const source = '1. one\n2. \n3. three\n4. four';
	const cursor = source.indexOf('2. ');

	const change = applyEnterKey(source, { start: cursor, end: cursor });

	assert.equal(change.text, '1. one\n\n1. three\n2. four');
	assert.equal(change.selectionStart, source.indexOf('2. '));
	assert.equal(change.selectionEnd, change.selectionStart);
});

test('applyDeleteBackward renumbers ordered list siblings after removing a middle item', () => {
	const source = '1. one\n2. two\n3. three';
	const start = source.indexOf('2. two');
	const end = start + '2. two\n'.length;

	const change = applyDeleteBackward(source, { start, end });

	assert.equal(change.text, '1. one\n2. three');
	assert.equal(change.selectionStart, start);
	assert.equal(change.selectionEnd, start);
});

test('applyDeleteForward renumbers ordered list siblings after removing a middle item', () => {
	const source = '1. one\n2. two\n3. three';
	const start = source.indexOf('2. two');
	const end = start + '2. two\n'.length;

	const change = applyDeleteForward(source, { start, end });

	assert.equal(change.text, '1. one\n2. three');
	assert.equal(change.selectionStart, start);
	assert.equal(change.selectionEnd, start);
});

test("renumbering with the editor's line index reads only the touched list and gives the same text", () => {
	const pieces = [
		'1. one',
		'2. two',
		'7. seven',
		'    1. nested',
		'    3. nested',
		'- dash',
		'```',
		'code',
		'plain',
		'',
		'# heading'
	];
	let state = 7;
	const random = (limit: number) => {
		state = (state * 1103515245 + 12345) & 0x7fffffff;
		return state % limit;
	};
	for (let round = 0; round < 400; round += 1) {
		const text = Array.from({ length: 4 + random(14) }, () => pieces[random(pieces.length)]).join(
			'\n'
		);
		const live = new LiveDocument(text);
		const context = { regionStart: (offset: number) => live.regionStart(offset) };
		const start = random(text.length + 1);
		const end = Math.min(text.length, start + (random(3) === 0 ? random(20) : 0));
		const selection = { start, end };
		for (const [name, run] of [
			['enter', (ctx?: typeof context) => applyEnterKey(text, selection, ctx)],
			['backspace', (ctx?: typeof context) => applyDeleteBackward(text, selection, ctx)],
			['delete', (ctx?: typeof context) => applyDeleteForward(text, selection, ctx)],
			['tab', (ctx?: typeof context) => applyTabKey(text, selection, false, ctx)],
			['shift-tab', (ctx?: typeof context) => applyTabKey(text, selection, true, ctx)]
		] as const) {
			assert.deepEqual(
				run(context),
				run(),
				`${name} at ${start}-${end} in ${JSON.stringify(text)}`
			);
		}
	}
});
