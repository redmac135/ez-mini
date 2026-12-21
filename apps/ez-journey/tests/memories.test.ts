import test from 'node:test';
import assert from 'node:assert/strict';
import { onThisDay, yearsAgo } from '../src/lib/journey/memories';

// Intent: "On this day" shows what was written on today's date in earlier years, newest first,
// and never today's own entries.

const entry = (id: string, createdAt: string) => ({ id, text: id, createdAt });

test('only earlier years on the same day, newest first', () => {
	const today = new Date('2026-12-21T15:00:00');
	const entries = [
		entry('now', '2026-12-21T09:00:00'),
		entry('last-year', '2025-12-21T10:00:00'),
		entry('older', '2023-12-21T10:00:00'),
		entry('other-day', '2025-12-20T10:00:00')
	];
	const found = onThisDay(entries, today);
	assert.deepEqual(
		found.map((item) => item.id),
		['last-year', 'older']
	);
	assert.equal(yearsAgo(found[1], today), 3);
});
