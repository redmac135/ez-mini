import test from 'node:test';
import assert from 'node:assert/strict';
import { rebaseText } from '../../../packages/editor/src/basic/rebase.ts';

test('rebaseText keeps edits made above and below the dictated line', () => {
	const merged = rebaseText(
		'top\nmiddle\nbottom',
		'top\nmiddle we said\nbottom',
		'T top\nmiddle\nbottom B'
	);

	assert.equal(merged.text, 'T top\nmiddle we said\nbottom B');
	assert.equal(merged.mapOffset('top\nmiddle we said'.length), 'T top\nmiddle we said'.length);
	assert.equal(
		merged.mapOffset('top\nmiddle we said\nbottom'.length),
		'T top\nmiddle we said\nbottom'.length
	);
});

test('rebaseText follows lines added or removed elsewhere', () => {
	assert.equal(rebaseText('a\nb\nc', 'a\nb said\nc', 'new\na\nb\nc').text, 'new\na\nb said\nc');
	assert.equal(rebaseText('a\nb\nc', 'a\nb\nc said', 'b\nc').text, 'b\nc said');
});

test('rebaseText keeps edits on neighbouring lines apart', () => {
	assert.equal(
		rebaseText('top\nmiddle we\nbottom', 'top\nmiddle we said.\nbottom', 'top\nmiddle\nbottom B')
			.text,
		'top\nmiddle said.\nbottom B'
	);
	assert.equal(rebaseText('one\ntwo', 'one said\ntwo', '1\ntwo more').text, '1 said\ntwo more');
});

test('rebaseText keeps the whole phrase when the other side lost its start', () => {
	// A stale save from elsewhere dropped the first words already dictated.
	const merged = rebaseText(
		'top\nmiddle we\nbottom',
		'top\nmiddle we said.\nbottom',
		'T top\nmiddle\nbottom B',
		'top\nmiddle\nbottom'
	);

	assert.equal(merged.text, 'T top\nmiddle we said.\nbottom B');
	assert.equal(merged.mapOffset('top\nmiddle we said.'.length), 'T top\nmiddle we said.'.length);
});

test('rebaseText keeps both sides when they changed the same place', () => {
	assert.equal(rebaseText('', 'spoken', 'typed ').text, 'typed spoken');
	// Their text inside the words we replaced survives.
	assert.equal(rebaseText('one two three', 'one 2', 'one two new three').text, 'one 2new ');
	assert.equal(rebaseText('word', 'ward', 'word').text, 'ward');
	// Their rewrite starting exactly where ours starts survives too.
	assert.equal(rebaseText('hello th', 'hello there', 'hello Xh', 'hello ').text, 'hello thereX');
	assert.equal(rebaseText('one two', 'one 2', 'one Two').text, 'one 2T');
	assert.equal(rebaseText('word', 'word', 'sword').text, 'sword');
});

test('rebaseText does not repeat a change both sides already have', () => {
	assert.equal(rebaseText('hello', 'hello.', 'hello.').text, 'hello.');
});

test('rebaseText keeps surrogate pairs whole', () => {
	assert.equal(rebaseText('😀', '😁', '😀 ok').text, '😁 ok');
});
