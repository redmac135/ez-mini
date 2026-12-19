import test from 'node:test';
import assert from 'node:assert/strict';
import {
	derivePageTitle,
	newPageDoc,
	readPageText,
	setPageContent,
	setPageTitle
} from '../src/lib/blank/doc';

test('issue 56 derives titles from meaningful formatted content', () => {
	for (const [content, expected] of [
		['# This is a title', 'This is a title'],
		['*This is a title*', 'This is a title'],
		['**This is a title**', 'This is a title'],
		['```\nthis is a title\n```', 'this is a title'],
		['\n  \n### **A useful title**\nMore text', 'A useful title'],
		['```js\n\nconst title = "hello";\n```', 'const title = "hello";'],
		['\n```\n\n```\n', 'Untitled'],
		['A *literal unfinished marker', 'A *literal unfinished marker'],
		['snake_case_name', 'snake_case_name'],
		['a*b*c', 'a*b*c'],
		['report **bold** and *italic*', 'report bold and italic'],
		['中文_测试_标题', '中文_测试_标题'],
		['ordinary   text', 'ordinary text'],
		['Notes ###', 'Notes ###'],
		['`inline code`', 'inline code']
	]) {
		assert.equal(derivePageTitle(content), expected, content);
	}
});

test('issue 56 preserves explicit titles and resumes automatic titles when cleared', () => {
	const doc = newPageDoc();
	setPageContent(doc, '# Original', null);
	assert.equal(readPageText(doc).title, 'Original');
	setPageTitle(doc, 'Custom', null);
	setPageContent(doc, '**Updated**', null);
	assert.equal(readPageText(doc).title, 'Custom');
	setPageTitle(doc, '', null);
	assert.equal(readPageText(doc).title, 'Updated');
	doc.destroy();
});
