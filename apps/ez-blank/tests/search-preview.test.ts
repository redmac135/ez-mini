import assert from 'node:assert/strict';
import test from 'node:test';
import { getSearchPreview, splitSearchMatch } from '../src/lib/search-preview.ts';

test('title-only searches do not create a body context preview', () => {
	assert.equal(getSearchPreview('first body line\nsecond body line', 'title query'), null);
	assert.deepEqual(splitSearchMatch('A matching title', 'MATCH'), [
		{ text: 'A ', matched: false },
		{ text: 'match', matched: true },
		{ text: 'ing title', matched: false }
	]);
});

test('body matches return the matching line with one surrounding line on each side', () => {
	assert.deepEqual(getSearchPreview('before\nThe needle is here\nafter\nfar away', 'NEEDLE'), {
		lines: ['before', 'The needle is here', 'after'],
		startLine: 0,
		endLine: 2
	});
});

test('body preview is bounded at the beginning and end of content', () => {
	assert.deepEqual(getSearchPreview('needle first\nsecond\nthird', 'needle'), {
		lines: ['needle first', 'second'],
		startLine: 0,
		endLine: 1
	});
	assert.deepEqual(getSearchPreview('first\nsecond\nneedle last', 'needle'), {
		lines: ['second', 'needle last'],
		startLine: 1,
		endLine: 2
	});
});

test('matched text remains literal data for safe rendering', () => {
	assert.deepEqual(splitSearchMatch('<script>alert("needle")</script>', 'needle'), [
		{ text: '<script>alert("', matched: false },
		{ text: 'needle', matched: true },
		{ text: '")</script>', matched: false }
	]);
	assert.deepEqual(splitSearchMatch('nothing', 'not found'), [{ text: 'nothing', matched: false }]);
});

test('highlights stay aligned when lowercasing changes character length', () => {
	assert.deepEqual(splitSearchMatch('İstanbul needle', 'needle'), [
		{ text: 'İstanbul ', matched: false },
		{ text: 'needle', matched: true }
	]);
	assert.deepEqual(splitSearchMatch('İİ needle İ needle', 'NEEDLE'), [
		{ text: 'İİ ', matched: false },
		{ text: 'needle', matched: true },
		{ text: ' İ ', matched: false },
		{ text: 'needle', matched: true }
	]);
	assert.deepEqual(splitSearchMatch('xİstanbul', 'i'), [
		{ text: 'x', matched: false },
		{ text: 'İ', matched: true },
		{ text: 'stanbul', matched: false }
	]);
});

test('context-sensitive lowercasing such as Greek final sigma still underlines the match', () => {
	assert.equal('ΟΔΟΣ'.toLocaleLowerCase(), 'οδος');
	assert.deepEqual(splitSearchMatch('ΟΔΟΣ', 'οδος'), [{ text: 'ΟΔΟΣ', matched: true }]);
});

test('a match deep inside a long line is brought into view with a leading ellipsis', () => {
	const prose = 'lorem ipsum dolor sit amet '.repeat(12);
	const preview = getSearchPreview(`Intro\n${prose}needle more text\nOutro`, 'needle');
	assert.ok(preview);
	const [before, matchLine, after] = preview.lines;
	assert.equal(before, 'Intro');
	assert.equal(after, 'Outro');
	assert.ok(matchLine.startsWith('…'));
	assert.ok(matchLine.endsWith('needle more text'));
	assert.ok(matchLine.indexOf('needle') <= 30, `match starts at ${matchLine.indexOf('needle')}`);
});

test('a match near the start of a line is not clipped', () => {
	assert.deepEqual(getSearchPreview('short needle line', 'needle')?.lines, ['short needle line']);
});
