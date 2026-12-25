import test from 'node:test';
import assert from 'node:assert/strict';
import { moveInTable, readTableRow, textWidth, type TableMove } from '../src/basic/tables.ts';
import { parseRendered } from '../src/basic/rendered.ts';

/** Presses a key in a text where `‸` is the caret, or two mark the ends of a selection. */
function press(marked: string, ...moves: TableMove[]) {
	let shown = marked;
	for (const move of moves) {
		const start = shown.indexOf('‸');
		const text = shown.replaceAll('‸', '');
		const end = shown.lastIndexOf('‸');
		const change = moveInTable(text, { start, end: end === start ? start : end - 1 }, move);
		if (!change) return null;
		const { selectionStart: from, selectionEnd: to } = change;
		const inside = change.text.slice(from, to);
		shown = change.text.slice(0, from) + '‸' + (inside ? `${inside}‸` : '') + change.text.slice(to);
	}
	return shown;
}

const lines = (...rows: string[]) => rows.join('\n');

test('Enter after a first row adds the dashes and an empty row', () => {
	assert.equal(
		press('| if I type this | then this |‸', 'down'),
		lines(
			'| if I type this | then this |',
			'| -------------- | --------- |',
			'| ‸               |           |'
		)
	);
	assert.equal(press('|a|b|‸', 'down'), lines('| a   | b   |', '| --- | --- |', '| ‸    |     |'));
	assert.equal(
		press('| only one |‸', 'down'),
		lines('| only one |', '| -------- |', '| ‸         |')
	);
});

test('Enter leaves lines that only look a little like a table', () => {
	for (const line of [
		'|',
		'||',
		'|  |',
		'|x|',
		'|x| + |y|',
		'|| note',
		'| a note',
		'|x| is big',
		'a | b'
	]) {
		assert.equal(press(`${line}‸`, 'down'), null, line);
	}
	// At the very start of a table, a plain line opens above it.
	assert.equal(press(lines('‸| a |', '| - |'), 'down'), null);
	// Several lines selected are edited as text.
	assert.equal(press(lines('| ‸a |', '| - |', '| b‸ |'), 'next'), null);
	assert.equal(
		moveInTable('| a |', { start: 5, end: 5 }, 'down', {
			regionStart: () => 0,
			inCode: () => true
		}),
		null
	);
});

test('Tab writes the first row cell by cell', () => {
	assert.equal(press('| Name‸', 'next'), '| Name | ‸    |');
	assert.equal(press('|Name‸', 'next'), '| Name | ‸    |');
	assert.equal(press('| Name | Age‸    |', 'next'), '| Name | Age | ‸    |');
	// A Tab too many before Enter leaves no empty column behind.
	assert.equal(
		press('| Name | Age | ‸    |', 'down'),
		lines('| Name | Age |', '| ---- | --- |', '| ‸     |     |')
	);
	assert.equal(press('|‸', 'next'), null);
});

test('Tab and Shift+Tab go through the cells, and Tab after the last one adds a row', () => {
	const table = lines('| a | b |', '|-|-|', '| ‸one | two |');
	const second = lines('| a   | b   |', '| --- | --- |', '| one | ‸two‸ |');
	assert.equal(press(table, 'next'), second);
	assert.equal(
		press(second, 'next'),
		lines('| a   | b   |', '| --- | --- |', '| one | two |', '| ‸    |     |')
	);
	assert.equal(press(second, 'previous'), second.replace('one | ‸two‸', '‸one‸ | two'));
	assert.equal(
		press(second, 'previous', 'previous'),
		lines('| a   | ‸b‸   |', '| --- | --- |', '| one | two |')
	);
	const first = lines('| ‸a‸   | b   |', '| --- | --- |', '| one | two |');
	assert.equal(press(second, 'previous', 'previous', 'previous'), first);
	assert.equal(press(first, 'previous'), first);
});

test('Tab after the last heading adds a column, which goes again if it stays empty', () => {
	const table = lines('| a   | b‸   |', '| --- | --- |', '| one | two |');
	const added = lines('| a   | b   | ‸    |', '| --- | --- | --- |', '| one | two |     |');
	assert.equal(press(table, 'next'), added);
	assert.equal(press(added, 'next'), lines('| a   | b   |', '| --- | --- |', '| ‸one‸ | two |'));
	assert.equal(
		press(added, 'previous'),
		lines('| a   | ‸b‸   |', '| --- | --- |', '| one | two |')
	);
});

test('Enter goes down a column, adds a row at the end, and leaves from an empty one', () => {
	const table = lines('| a | b |', '| - | - |', '| 1 | ‸2 |', '| 3 | 4 |');
	const below = lines('| a   | b   |', '| --- | --- |', '| 1   | 2   |', '| 3   | ‸4‸   |');
	assert.equal(press(table, 'down'), below);
	const added = below.replaceAll('‸', '') + '\n| ‸    |     |';
	assert.equal(press(below, 'down'), added);
	assert.equal(press(`${added}\nafter`, 'down'), below.replaceAll('‸', '') + '\n‸\nafter');
	assert.equal(press(`before\n${added}`, 'down'), `before\n${below.replaceAll('‸', '')}\n‸`);
});

test('columns match their widest cell, above or below, and keep their alignment', () => {
	assert.equal(
		press(
			lines('| l | c | r | n |', '|:-|:-:|-:|-|', '| wider | wider | wider | ‸x |'),
			'previous'
		),
		lines(
			'| l     |   c   |     r | n   |',
			'| :---- | :---: | ----: | --- |',
			'| wider | wider | ‸wider‸ | x   |'
		)
	);
	// Rows with too few cells get them; a row with more widens the table.
	assert.equal(
		press(lines('| a | b |', '|-|-|', '| ‸1', '| 1 | 2 | 3 |'), 'next'),
		lines(
			'| a   | b   |     |',
			'| --- | --- | --- |',
			'| 1   | ‸    |     |',
			'| 1   | 2   | 3   |'
		)
	);
});

test('the dashes count as the end of the first row', () => {
	const table = lines('| a   | b   |', '| -‸-- | --- |', '| 1   | 2   |');
	assert.equal(press(table, 'next'), lines('| a   | b   |', '| --- | --- |', '| ‸1‸   | 2   |'));
	assert.equal(press(table, 'down'), lines('| a   | b   |', '| --- | --- |', '| ‸1‸   | 2   |'));
	assert.equal(
		press(table, 'previous'),
		lines('| a   | ‸b‸   |', '| --- | --- |', '| 1   | 2   |')
	);
});

test('a table begins on the line above its dashes', () => {
	assert.equal(press(lines('| a note |‸', '| a |', '| - |'), 'down'), null);
	assert.equal(
		press(lines('| a note', '| a‸ |', '| - |'), 'down'),
		lines('| a note', '| a   |', '| --- |', '| ‸    |')
	);
	// Rows pasted without dashes get them.
	assert.equal(
		press(lines('| a | b |', '| 1 | 2 |‸'), 'down'),
		lines('| a   | b   |', '| --- | --- |', '| 1   | 2   |', '| ‸    |     |')
	);
});

test('a pipe that is escaped, in code or in a page link stays in its cell', () => {
	assert.deepEqual(readTableRow('| a \\| b | `c|d` | [[id|Page]] | `e | f').cells, [
		' a \\| b ',
		' `c|d` ',
		' [[id|Page]] ',
		' `e ',
		' f'
	]);
});

test('a table between quotes is written on its own, and rendered as one table', () => {
	const page = press(lines('> above', '| Page | n |‸', '> below'), 'down')!;
	assert.equal(
		page,
		lines('> above', '| Page | n   |', '| ---- | --- |', '| ‸     |     |', '> below')
	);
	const filled = press(page.replace('‸', '[[id|Page]] and `a|b`‸'), 'next')!.replace('‸', 'x');
	const blocks = parseRendered(filled);
	assert.deepEqual(
		blocks.map((block) => block.type),
		['quote', 'table', 'quote']
	);
	const table = blocks[1]!;
	assert.ok(table.type === 'table');
	assert.equal(table.head.length, 2);
	assert.deepEqual(
		table.rows.map((row) => row.cells.map((cell) => cell.map((node) => node.type))),
		[[['page_link', 'text', 'code'], ['text']]]
	);
	// Leaving the table above a quote does not touch the quote.
	assert.equal(
		press(page, 'down'),
		lines('> above', '| Page | n   |', '| ---- | --- |', '‸', '> below')
	);
});

test('wide letters and emoji take two columns', () => {
	assert.equal(textWidth('plain'), 5);
	assert.equal(textWidth('é é'), 3);
	assert.equal(textWidth('你好'), 4);
	assert.equal(textWidth('한국어'), 6);
	assert.equal(textWidth('👩‍👩‍👧 ❤️ ok'), 8);
	assert.equal(
		press('| 你好吗 | b |‸', 'down'),
		lines('| 你好吗 | b   |', '| ------ | --- |', '| ‸       |     |')
	);
});

test('writing a lined-up table again changes nothing', () => {
	const words = ['', 'a', 'two words', '你好', '**b**', '`x|y`', '\\|', '🎉'];
	let seed = 7;
	const pick = (count: number) => (seed = (seed * 48271) % 2147483647) % count;
	for (let round = 0; round < 500; round += 1) {
		const columns = 1 + pick(4);
		const row = () => `|${Array.from({ length: columns }, () => words[pick(8)]).join('|')}|`;
		const head = `|${Array.from({ length: columns }, () => 'h').join('|')}|`;
		const rule = `|${Array.from({ length: columns }, () => ['-', ':-', '-:', ':-:'][pick(4)]).join('|')}|`;
		const text = [head, rule, row(), row()].join('\n');
		const caret = { start: 1 + pick(head.length - 1), end: 0 };
		caret.end = caret.start;
		const once = moveInTable(text, caret, 'previous')!;
		const again = moveInTable(
			once.text,
			{ start: once.selectionStart, end: once.selectionEnd },
			'previous'
		)!;
		assert.equal(again.text, once.text);
		const width = new Set(once.text.split('\n').map(textWidth));
		assert.equal(width.size, 1, once.text);
	}
});
