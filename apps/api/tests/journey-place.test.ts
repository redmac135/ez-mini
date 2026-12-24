import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeJourneyEntryPayload } from '../src/journey/routes.ts';
import { ApiError } from '../src/http/errors.ts';

// Intent: a journey entry can carry a place and, when written for an earlier day, when it was
// really written; an older client that sends neither must not wipe what another device set.

const base = {
	id: '57b177d2-4a84-42df-873d-dbb8e45def49',
	text: 'Walk',
	created_at: '2026-12-19T15:00:00.000Z',
	updated_at: '2026-12-21T15:00:00.000Z',
	deleted_at: null
};

test('place and written_at pass through, trimmed', () => {
	const entry = normalizeJourneyEntryPayload(
		{ ...base, place: '  Harbourfront ', written_at: '2026-12-21T15:00:00.000Z' },
		'user-a'
	);
	assert.equal(entry.place, 'Harbourfront');
	assert.equal(entry.written_at, '2026-12-21T15:00:00.000Z');
});

test('an empty place is stored as none', () => {
	assert.equal(normalizeJourneyEntryPayload({ ...base, place: '   ' }, 'user-a').place, null);
});

test('a payload without the fields leaves them out, so a PATCH keeps them', () => {
	const entry = normalizeJourneyEntryPayload(base, 'user-a');
	assert.ok(!('place' in entry));
	assert.ok(!('written_at' in entry));
	assert.ok(!('time_set' in entry));
});

test('bad values are refused', () => {
	assert.throws(() => normalizeJourneyEntryPayload({ ...base, place: 4 }, 'user-a'), ApiError);
	assert.throws(
		() => normalizeJourneyEntryPayload({ ...base, place: 'x'.repeat(201) }, 'user-a'),
		ApiError
	);
	assert.throws(
		() => normalizeJourneyEntryPayload({ ...base, written_at: 'yesterday' }, 'user-a'),
		ApiError
	);
});

test('a place can carry its Google place id', () => {
	const entry = normalizeJourneyEntryPayload(
		{ ...base, place: 'Café Tati', place_id: 'ChIJN1t_tDeuEmsRUsoyG83frY4' },
		'user-a'
	);
	assert.equal(entry.place_id, 'ChIJN1t_tDeuEmsRUsoyG83frY4');
	assert.throws(
		() => normalizeJourneyEntryPayload({ ...base, place: 'x', place_id: 'not an id!' }, 'user-a'),
		ApiError
	);
	const cleared = normalizeJourneyEntryPayload({ ...base, place: '', place_id: 'abc' }, 'user-a');
	assert.equal(cleared.place_id, null);
});

test('a chosen time passes through as true or false, and nothing else', () => {
	for (const chosen of [true, false]) {
		const entry = normalizeJourneyEntryPayload({ ...base, time_set: chosen }, 'user-a');
		assert.equal(entry.time_set, chosen);
	}
	for (const bad of [null, 'yes', 1]) {
		assert.throws(
			() => normalizeJourneyEntryPayload({ ...base, time_set: bad }, 'user-a'),
			ApiError
		);
	}
});
