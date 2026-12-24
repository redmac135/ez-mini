import test from 'node:test';
import assert from 'node:assert/strict';
import { photoMarkdown } from '@ez/media';
import { dotsByDay, entryWords } from '../src/lib/journey/activity';

// Intent: a calendar day has one dot per 100 words in the entries for that day, never fewer than
// one when it has an entry and never more than five.

const words = (count: number) => Array.from({ length: count }, () => 'word').join(' ');
const entry = (createdAt: string, text: string) => ({ createdAt, text });
const photo = photoMarkdown('abcdefghij0123456789', 'Up the stairs');

test('dots follow the words, from one up to five', () => {
	for (const [count, dots] of [
		[1, 1],
		[99, 1],
		[100, 1],
		[199, 1],
		[200, 2],
		[499, 4],
		[500, 5],
		[5000, 5]
	]) {
		const found = dotsByDay([entry('2026-12-21T09:00:00', words(count))]);
		assert.equal(found.get('2026-12-21'), dots, `${count} words`);
	}
});

test('entries for one day add up, and a day with none has no dots', () => {
	const found = dotsByDay([
		entry('2026-12-21T09:00:00', words(120)),
		entry('2026-12-21T21:00:00', words(180)),
		entry('2026-12-20T09:00:00', words(40))
	]);
	assert.deepEqual(
		[...found],
		[
			['2026-12-21', 3],
			['2026-12-20', 1]
		]
	);
});

test('words count for the day the entry is for, not the day it was written', () => {
	const backdated = {
		...entry('2026-12-01T12:00:00', words(200)),
		writtenAt: '2026-12-21T09:00:00'
	};
	const found = dotsByDay([backdated]);
	assert.deepEqual([...found], [['2026-12-01', 2]]);
});

test('a photo counts only its caption, and a photo alone still shows its day', () => {
	assert.equal(entryWords(`Before\n${photo}\nand after`), 6);
	assert.equal(entryWords(photoMarkdown('abcdefghij0123456789')), 0);
	const found = dotsByDay([entry('2026-12-21T09:00:00', photoMarkdown('abcdefghij0123456789'))]);
	assert.equal(found.get('2026-12-21'), 1);
});
