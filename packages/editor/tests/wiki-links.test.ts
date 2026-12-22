import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocument, renderEditorLine } from '../src/basic/parser.ts';
import {
	findLinkQuery,
	insertPageLink,
	linkLabel,
	matchPages,
	pageIdFromLinkTarget,
	pageLinkTarget
} from '../src/basic/wiki-links.ts';

// Issue #51: `[[` opens a list of pages, and a chosen page becomes `[[username/id|Title]]`.

const ID = '0b6a3c1e-2f4d-4a8b-9c7d-5e6f7a8b9c0d';

test('a link reads as its label and keeps every character of its source', () => {
	const text = `See [[ann/${ID}|Trip plan]] and [[${ID}]] or [[broken`;
	const [line] = buildDocument(text).lines;
	const links = line!.inline.filter((node) => node.type === 'wiki_link');
	assert.deepEqual(
		links.map((node) => [node.text, node.type === 'wiki_link' ? node.target : '']),
		[
			['Trip plan', `ann/${ID}`],
			[ID, ID]
		]
	);
	const html = renderEditorLine(line!);
	assert.ok(html.includes(`data-wiki-target="ann/${ID}"`));
	// The editor's text is the DOM's text: nothing may be dropped or added.
	assert.equal(html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'), text);
});

test('brackets inside a link, or none closing it, leave plain text', () => {
	for (const text of ['[[a[b]]', '[[ ]]', '[[open', 'a ]] b']) {
		const [line] = buildDocument(text).lines;
		assert.ok(
			line!.inline.every((node) => node.type !== 'wiki_link'),
			text
		);
	}
});

test('the query is what follows the nearest [[ on the caret line', () => {
	assert.deepEqual(findLinkQuery('Notes [[tri', 11), { start: 6, query: 'tri' });
	assert.deepEqual(findLinkQuery('a\n[[', 4), { start: 2, query: '' });
	assert.equal(findLinkQuery('[[done]] after', 14), null);
	assert.equal(findLinkQuery('[[a|b', 5), null);
	assert.equal(findLinkQuery('[[\nnext', 7), null);
	assert.equal(findLinkQuery('no link', 7), null);
});

test('choosing a page writes the whole link and puts the caret after it', () => {
	const result = insertPageLink('Go [[tri and on', 3, 8, {
		target: `ann/${ID}`,
		title: 'Trip | plan [draft]'
	});
	assert.equal(result.text, `Go [[ann/${ID}|Trip plan draft]] and on`);
	assert.equal(result.caret, `Go [[ann/${ID}|Trip plan draft]]`.length);
	// A closing ]] typed ahead of time is used, not doubled.
	assert.equal(
		insertPageLink('[[tri]]', 0, 5, { target: ID, title: 'Trip' }).text,
		`[[${ID}|Trip]]`
	);
	assert.equal(linkLabel('  '), 'Untitled');
});

test('targets name the page by id, with the username when there is one', () => {
	assert.equal(pageLinkTarget('ann', ID), `ann/${ID}`);
	assert.equal(pageLinkTarget(null, ID), ID);
	assert.equal(pageIdFromLinkTarget(` ann/${ID.toUpperCase()} `), ID);
	assert.equal(pageIdFromLinkTarget('ann/trip-plan'), null);
});

test('pages that start with the query come first', () => {
	const pages = [{ title: 'Old trip notes' }, { title: 'Trip plan' }, { title: 'Groceries' }];
	assert.deepEqual(
		matchPages(pages, 'trip').map((page) => page.title),
		['Trip plan', 'Old trip notes']
	);
	assert.equal(matchPages(pages, '').length, 3);
});
