import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocument } from '../src/basic/parser.ts';
import { parseRendered, parseRenderedInline, type RenderedInline } from '../src/basic/rendered.ts';

// Intent: the rendered view hides Markdown's marks and never the words. A line is the same kind of
// thing in both views. A shared page is someone else's text, so a link opens only a web address.

/** Compact form: `*x*` emphasis, `**x**` strong, `~x~` struck, `<href|x>` link, `{x}` code. */
function show(nodes: RenderedInline[]): string {
	return nodes
		.map((node) => {
			if (node.type === 'text') return node.text;
			if (node.type === 'code') return `{${node.text}}`;
			if (node.type === 'page_link') return `[${node.target}|${node.text}]`;
			const inside = show(node.children);
			if (node.type === 'strong') return `**${inside}**`;
			if (node.type === 'emphasis') return `*${inside}*`;
			if (node.type === 'strike') return `~${inside}~`;
			return `<${node.href}|${inside}>`;
		})
		.join('');
}
const inline = (raw: string) => show(parseRenderedInline(raw));
const kinds = (text: string) => parseRendered(text).map((block) => block.type);

test('bold and italics are read, one inside the other too', () => {
	assert.deepEqual(parseRenderedInline('a *b*'), [
		{ type: 'text', text: 'a ' },
		{ type: 'emphasis', children: [{ type: 'text', text: 'b' }] }
	]);
	assert.deepEqual(parseRenderedInline('***b***'), [
		{
			type: 'strong',
			children: [{ type: 'emphasis', children: [{ type: 'text', text: 'b' }] }]
		}
	]);
	for (const nested of ['**a *b* c**', '*a **b** c*', '**a *b***']) {
		assert.equal(inline(nested), nested);
	}
});

test('stars that mark nothing stay', () => {
	for (const text of ['a * b * c', '*open', '****', '2*3', '** no**']) {
		assert.deepEqual(parseRenderedInline(text), [{ type: 'text', text }]);
	}
});

test('code keeps the marks inside it', () => {
	assert.equal(inline('`a *b*` and ~~gone~~'), '{a *b*} and ~gone~');
});

test('page links show their label, or their target', () => {
	assert.equal(
		inline('[[Paint]] and [[House/Contacts|who to call]]'),
		'[Paint|Paint] and [House/Contacts|who to call]'
	);
	assert.equal(inline('[[ ]]'), '[[ ]]');
});

test('web links open only web and mail addresses', () => {
	assert.equal(inline('[**b**](https://a.example/x)'), '<https://a.example/x|**b**>');
	assert.equal(
		inline('see https://a.example/x.'),
		'see <https://a.example/x|https://a.example/x>.'
	);
	assert.equal(inline('[mail](mailto:a@b.example)'), '<mailto:a@b.example|mail>');
	for (const unsafe of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](/local)']) {
		assert.equal(inline(unsafe), unsafe);
	}
});

test('blocks', () => {
	assert.deepEqual(
		kinds(
			'# a\n\nb\nc\n\n- d\n    - e\n1. f\n\n```js\n# g\n```\n> h\n---\n![i](photo:abc)\n| j | k |\n| - | - |\n| l | m |'
		),
		'heading blank paragraph blank list blank code quote divider image table'.split(' ')
	);
	assert.deepEqual(kinds(''), ['blank']);
	assert.deepEqual(kinds('#tag\n>5'), ['paragraph']);
});

test('every empty line is kept, inside a quote too', () => {
	assert.deepEqual(
		parseRendered('# a\n\nb\n\n  \n\nc\nd\n').map((block) => [block.type, block.line]),
		[
			['heading', 0],
			['blank', 1],
			['paragraph', 2],
			['blank', 3],
			['blank', 4],
			['blank', 5],
			['paragraph', 6],
			['blank', 8]
		]
	);
	assert.deepEqual(kinds('- a\n\n- b'), ['list', 'blank', 'list']);
	const [quote] = parseRendered('> a\n>\n> b');
	assert.ok(quote!.type === 'quote');
	assert.deepEqual(
		quote!.blocks.map((block) => block.type),
		['paragraph', 'blank', 'paragraph']
	);
});

test('a code block holds everything to its closing fence, or to the end', () => {
	const [code] = parseRendered('```js\n# a\n\n> b\n```');
	assert.deepEqual(code, {
		type: 'code',
		line: 0,
		language: 'js',
		rows: [
			{ line: 1, text: '# a' },
			{ line: 2, text: '' },
			{ line: 3, text: '> b' }
		]
	});
	assert.deepEqual(kinds('```\nstill open\n\n# a'), ['code']);
});

test('a quote is read like a page, quotes inside it included', () => {
	const [quote, , after] = parseRendered('> a\n> - b\n> > c\n\nd');
	assert.equal(quote!.type, 'quote');
	assert.deepEqual(
		quote!.type === 'quote' && quote!.blocks.map((block) => [block.type, block.line]),
		[
			['paragraph', 0],
			['list', 1],
			['quote', 2]
		]
	);
	assert.equal(after!.line, 4);
});

test('a table row may be short, and a line with a bar in it is no table', () => {
	const [table] = parseRendered('| a | b |\n|---|:-:|\n| *c* |\nafter');
	assert.ok(table!.type === 'table');
	assert.deepEqual(table.head.map(show), ['a', 'b']);
	assert.deepEqual(
		table.rows.map((row) => row.cells.map(show)),
		[['*c*']]
	);
	assert.deepEqual(kinds('this | that\nthe other'), ['paragraph']);
});

test('a pipe that is escaped, in code or in a page link stays in its cell', () => {
	const cells = (row: string) => {
		const [table] = parseRendered(`| a | b |\n| - | - |\n${row}`);
		return table!.type === 'table' && table!.rows[0]!.cells.map(show);
	};
	assert.deepEqual(cells('| [[House|home]] | `x|y` |'), ['[House|home]', '{x|y}']);
	assert.deepEqual(cells('| a \\| b | c |'), ['a | b', 'c']);
	assert.deepEqual(cells('| a || c'), ['a', '', 'c']);
	assert.deepEqual(cells('a|b'), ['a', 'b']);
});

test('a table can have one column', () => {
	const [table] = parseRendered('| a |\n| --- |\n| b |');
	assert.ok(table!.type === 'table');
	assert.deepEqual(table.head.map(show), ['a']);
	// Dashes with no pipe are a divider.
	assert.deepEqual(kinds('| a |\n---'), ['paragraph', 'divider']);
});

test('headings, lists, quotes and code fall on the same lines as in the editor', () => {
	const pieces = [
		'# a',
		'###### b',
		'#c',
		'- d',
		'    - e',
		'  - f',
		'2. g',
		'```',
		'```js',
		'> h',
		'>i',
		'',
		'j',
		'*k*'
	];
	let seed = 7;
	const next = (below: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % below;
	for (let round = 0; round < 300; round += 1) {
		const text = Array.from({ length: 12 }, () => pieces[next(pieces.length)]).join('\n');
		const expected = buildDocument(text)
			.lines.filter((line) => line.kind === 'heading' || line.kind.endsWith('list_item'))
			.map((line) => line.index);
		const drawn = parseRendered(text).flatMap((block) =>
			block.type === 'heading'
				? [block.line]
				: block.type === 'list'
					? block.rows.map((row) => row.line)
					: []
		);
		assert.deepEqual(drawn, expected, text);
	}
});
