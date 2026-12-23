import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocument } from '../../../packages/editor/src/basic/parser.ts';
import { LiveDocument } from '../../../packages/editor/src/basic/live-document.ts';
import { applyDeleteBackward } from '../../../packages/editor/src/basic/commands.ts';

test('a boundary between the editor lines maps to the start of the line after it', () => {
	for (const text of ['```js\nconst x = 1;\n```', '```\n\n```', 'one\n\n\ntwo']) {
		const document = buildDocument(text);
		const live = new LiveDocument(text);
		assert.equal(live.tree.count, document.lines.length);
		for (let index = 0; index < document.lines.length; index += 1) {
			assert.equal(live.startOf(live.tree.get(index)), document.lines[index]?.range.start);
		}
		assert.equal(live.length, document.text.length);
	}
});

test('deleting backward from the start of a pasted line removes the line break in one step', () => {
	const document = buildDocument('alpha\r\nbeta');
	const cursor = document.lines[1]?.range.start ?? 0;

	const change = applyDeleteBackward(document.text, { start: cursor, end: cursor });

	assert.equal(change.text, 'alphabeta');
	assert.equal(change.selectionStart, 'alpha'.length);
	assert.equal(change.selectionEnd, change.selectionStart);
});
