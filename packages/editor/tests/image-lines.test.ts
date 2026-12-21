import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocument, parseImageLine, renderEditorLine } from '../src/basic/parser.ts';

// Intent: a picture is a Markdown line of its own that journey and Blank both draw; the line
// keeps all of its text, so caret offsets, undo and sync see plain text.

test('a lone image line is recognised; inline or broken ones are not', () => {
	assert.deepEqual(parseImageLine('![The lake](photo:k3j9x2m1q8w7e5r4t6y0)'), {
		alt: 'The lake',
		src: 'photo:k3j9x2m1q8w7e5r4t6y0'
	});
	assert.equal(parseImageLine('see ![x](photo:abc) here'), null);
	assert.equal(parseImageLine('![x](has space)'), null);
});

test('the rendered line keeps exactly its source as text', () => {
	const raw = '![Lake <dawn> & "fog"](photo:k3j9x2m1q8w7e5r4t6y0)';
	const html = renderEditorLine(buildDocument(raw).lines[0]);
	assert.match(html, /class="line image"/);
	assert.match(html, /data-src="photo:k3j9x2m1q8w7e5r4t6y0"/);
	assert.match(html, /alt="Lake &lt;dawn&gt; &amp; &quot;fog&quot;"/);
	const text = html
		.replace(/<span class="image-frame"[^]*?<\/span>/, '')
		.replace(/<[^>]+>/g, '')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, '&');
	assert.equal(text, raw);
});

test('ordinary paragraphs are unchanged', () => {
	const html = renderEditorLine(buildDocument('Just text').lines[0]);
	assert.doesNotMatch(html, /image/);
});
