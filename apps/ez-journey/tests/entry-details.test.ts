import assert from 'node:assert/strict';
import test from 'node:test';
import { entryDetails, photoMoments } from '../src/lib/journey/entry-details.ts';

// Intent: an entry's details say when it was really written and last changed, never the day or
// time it is about.

const written = '2026-12-23T03:14:20.000Z';

test('an entry saved once was never modified', () => {
	assert.deepEqual(entryDetails({ createdAt: written, updatedAt: written }), {
		created: new Date(written),
		modified: null
	});
	// The server writes the same moment another way.
	const remote = '2026-12-23T03:14:20+00:00';
	assert.equal(entryDetails({ createdAt: written, updatedAt: remote }).modified, null);
});

test('a later save is when it was last modified', () => {
	const updatedAt = '2026-12-24T14:41:00.000Z';
	assert.deepEqual(entryDetails({ createdAt: written, updatedAt }), {
		created: new Date(written),
		modified: new Date(updatedAt)
	});
});

test('an entry for an earlier day was created when it was written', () => {
	const entry = { createdAt: '2026-12-19T23:30:00.000Z', writtenAt: written, updatedAt: written };
	assert.deepEqual(entryDetails(entry), { created: new Date(written), modified: null });
});

test('times that show as the same minute are not a change, and an unknown one is none', () => {
	const updatedAt = '2026-12-23T03:14:59.000Z';
	assert.equal(entryDetails({ createdAt: written, updatedAt }).modified, null);
	assert.equal(entryDetails({ createdAt: written }).modified, null);
});

test('a photo taken earlier the same day keeps when its entry was written', () => {
	const now = new Date(written);
	const moments = photoMoments(new Date('2026-12-23T01:05:00.000Z'), true, now);
	assert.equal(moments.createdAt, '2026-12-23T01:05:00.000Z');
	assert.deepEqual(entryDetails(moments), { created: now, modified: null });
});

test('a photo entry for another day keeps when it was written, with no time chosen', () => {
	const now = new Date(written);
	const moments = photoMoments(new Date('2026-12-19T03:14:20.000Z'), false, now);
	assert.deepEqual(entryDetails(moments), { created: now, modified: null });
});

test('a photo added now has one moment, however long saving it took', () => {
	const at = new Date('2026-12-23T03:14:57.000Z');
	const moments = photoMoments(at, false, new Date('2026-12-23T03:15:04.000Z'));
	assert.equal(moments.writtenAt, null);
	assert.deepEqual(entryDetails(moments), { created: at, modified: null });
});
