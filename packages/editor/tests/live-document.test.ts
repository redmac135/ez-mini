import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveDocument, diffText } from '../src/basic/live-document.ts';
import { buildDocument } from '../src/basic/parser.ts';

// The editor re-reads only the lines an edit touches. These tests check that what it holds
// after any series of edits is exactly what parsing the whole text from scratch gives.

const PIECES = [
	'plain words',
	'',
	'   ',
	'# Heading',
	'## Sub *heading*',
	'- item',
	'    - nested item',
	'1. first',
	'2. second',
	'    1. nested',
	'10. tenth',
	'```',
	'```js',
	'```js  ',
	'```py',
	'code **not bold**',
	'a **bold** and *em* and `code`',
	'[[page|Label]] link',
	'![photo](photo:1)',
	'tab\there',
	'emoji 🎉 here',
	'> quote with **bold**',
	'> ',
	'>',
	'>> deeper',
	'> > deeper still',
	'>5 cats'
];

function seeded(seed: number) {
	let state = seed;
	return (limit: number) => {
		state = (state * 1103515245 + 12345) & 0x7fffffff;
		return state % limit;
	};
}

function randomText(random: (limit: number) => number, lines: number) {
	return Array.from({ length: lines }, () => PIECES[random(PIECES.length)]).join('\n');
}

function expectSameAsFullParse(live: LiveDocument, label: string) {
	const full = buildDocument(live.text);
	const lines = [...live.tree.all()];
	assert.equal(lines.length, full.lines.length, `${label}: line count`);
	lines.forEach((line, index) => {
		const expected = full.lines[index]!;
		assert.deepEqual(
			{
				raw: line.text,
				start: live.startOf(line),
				kind: line.info.kind,
				prefix: line.info.prefix,
				listLevel: line.info.listLevel,
				listNumber: line.info.listNumber,
				headingLevel: line.info.headingLevel,
				language: line.info.codeBlockLanguage,
				inline: line.info.inline.map((node) => [node.type, node.text])
			},
			{
				raw: expected.raw,
				start: expected.range.start,
				kind: expected.kind,
				prefix: expected.prefix,
				listLevel: expected.listLevel,
				listNumber: expected.listNumber,
				headingLevel: expected.headingLevel,
				language: expected.codeBlockLanguage,
				inline: expected.inline.map((node) => [node.type, node.text])
			},
			`${label}: line ${index}`
		);
	});
	const text = live.text;
	const trimmed = text.trim();
	assert.deepEqual(
		live.stats(),
		{
			words: trimmed ? trimmed.split(/\s+/).length : 0,
			characters: text.length,
			paragraphs: trimmed ? trimmed.split(/\n\s*\n+/).filter(Boolean).length : 0,
			lines: text ? text.split('\n').length : 0
		},
		`${label}: counts`
	);
}

test('random edits leave the same lines and counts as parsing the whole page', () => {
	for (let seed = 1; seed <= 40; seed += 1) {
		const random = seeded(seed);
		const live = new LiveDocument(randomText(random, 30));
		expectSameAsFullParse(live, `seed ${seed} start`);
		for (let step = 0; step < 60; step += 1) {
			const from = random(live.length + 1);
			const to = Math.min(live.length, from + random(step % 10 === 0 ? 200 : 8));
			const insert = random(3) === 0 ? '' : random(2) ? randomText(random, 1 + random(5)) : '```';
			const next = live.text.slice(0, from) + insert + live.text.slice(to);
			live.setText(next);
			assert.equal(live.text, next);
			expectSameAsFullParse(live, `seed ${seed} step ${step}`);
		}
	}
});

test('a fence opened by an edit turns the lines below into code until the next fence', () => {
	const live = new LiveDocument('a\n- b\n# c\n```\nd\n```\ne');
	live.setText('```\na\n- b\n# c\n```\nd\n```\ne');
	expectSameAsFullParse(live, 'opened');
	assert.equal([...live.tree.all()][3]!.info.kind, 'code_content');
	live.setText('a\n- b\n# c\n```\nd\n```\ne');
	expectSameAsFullParse(live, 'closed again');
});

test('Windows line breaks are read as plain ones', () => {
	const live = new LiveDocument('a\r\nb');
	live.setText('a\r\nb\r\nc\rd');
	assert.equal(live.text, 'a\nb\nc\nd');
	expectSameAsFullParse(live, 'crlf');
});

test('the changed span is found exactly, without splitting an emoji', () => {
	assert.equal(diffText('same', 'same'), null);
	assert.deepEqual(diffText('abcdef', 'abXYef'), { from: 2, to: 4, insert: 'XY' });
	const long = 'x'.repeat(5000);
	assert.deepEqual(diffText(`${long}a${long}`, `${long}bb${long}`), {
		from: 5000,
		to: 5001,
		insert: 'bb'
	});
	// 😀 and 😁 share their first code unit.
	assert.deepEqual(diffText('a😀b', 'a😁b'), { from: 1, to: 3, insert: '😁' });
});

test('copying a list item from a long page reads only its list', () => {
	const live = new LiveDocument('intro\n\n1. one\n2. **two**\n3. three\n\nafter');
	const start = live.text.indexOf('two');
	assert.equal(
		live.selectionHtml(start - 2, start + 5),
		'<div style="white-space: pre-wrap;"><ol><li><strong>two</strong></li></ol></div>'
	);
	assert.deepEqual(live.region(start, start), {
		start: live.text.indexOf('1.'),
		end: live.text.indexOf('three') + 'three'.length
	});
});

test('a quote line in a code block is code', () => {
	const live = new LiveDocument('> quote\n```\n> code\n```');
	assert.deepEqual(
		[...live.tree.all()].map((line) => line.info.kind),
		['quote', 'code_fence', 'code_content', 'code_fence']
	);
	assert.equal(live.inCode(live.text.indexOf('quote')), false);
	assert.equal(live.inCode(live.text.indexOf('code')), true);
});

test('timing: a 100,000-line paste and typing after it touch only the changed lines', (t) => {
	const lines = Array.from({ length: 100_000 }, (_, index) => `line ${index} with **some** words`);
	const pasted = lines.join('\n');
	const page = 'Notes\n\n- one\n- two\n\nend';

	// Before: every edit parsed the whole page.
	let started = performance.now();
	buildDocument(page.slice(0, 6) + pasted + page.slice(6));
	const fullPaste = performance.now() - started;
	const big = page.slice(0, 6) + pasted + page.slice(6);
	started = performance.now();
	for (let index = 0; index < 20; index += 1) {
		buildDocument(big.slice(0, 3) + 'x'.repeat(index) + big.slice(3));
	}
	const fullKey = (performance.now() - started) / 20;

	// After: the paste reads the pasted lines once; a keystroke reads one line.
	const live = new LiveDocument(page);
	started = performance.now();
	live.apply({ from: 6, to: 6, insert: pasted });
	const livePaste = performance.now() - started;
	started = performance.now();
	for (let index = 0; index < 200; index += 1) {
		live.apply({ from: 3 + index, to: 3 + index, insert: 'x' });
	}
	const liveKey = (performance.now() - started) / 200;
	started = performance.now();
	for (let index = 0; index < 200; index += 1) live.stats();
	const liveCounts = (performance.now() - started) / 200;

	t.diagnostic(
		`100,000-line paste: full parse ${fullPaste.toFixed(1)} ms, line model ${livePaste.toFixed(1)} ms; ` +
			`a keystroke after it: full parse ${fullKey.toFixed(2)} ms, line model ${liveKey.toFixed(3)} ms; ` +
			`counts ${liveCounts.toFixed(4)} ms`
	);
	// The paste lands on the empty second line, so it adds one line fewer than it holds.
	assert.equal(live.tree.count, 100_000 + 5);
	// What is left of a keystroke on a page this size is JavaScript copying the page's text
	// string once (a native copy of about 3 MB), not work per line.
	assert.ok(liveKey < fullKey / 20, `a keystroke took ${liveKey} ms against ${fullKey} ms`);
});

test('a caret hint never changes what the diff says, only how fast it is found', () => {
	const random = seeded(99);
	for (let round = 0; round < 3000; round += 1) {
		const previous = randomText(random, 1 + random(6));
		const from = random(previous.length + 1);
		const to = Math.min(previous.length, from + random(5));
		const next = previous.slice(0, from) + ['', 'a', '\n', 'xyz'][random(4)] + previous.slice(to);
		const hint = random(3) === 0 ? random(previous.length + 2) : from;
		const edit = diffText(previous, next, hint);
		if (!edit) {
			assert.equal(previous, next);
			continue;
		}
		assert.equal(previous.slice(0, edit.from) + edit.insert + previous.slice(edit.to), next);
		assert.deepEqual(edit, diffText(previous, next));
	}
});
