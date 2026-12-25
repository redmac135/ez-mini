import test from 'node:test';
import assert from 'node:assert/strict';
import {
	atTime,
	chosenTime,
	entryMoments,
	pickedMoment,
	startingTime,
	timeOfDay
} from '../src/lib/journey/entry-time';
import { journeyEntryDateKey } from '../src/lib/journey/navigation';

// Intent: an entry can have a time of its own. Setting, changing or clearing it, and moving the
// entry to another day, never touch when it was written.

const zone = process.env.TZ;
test.beforeEach(() => {
	process.env.TZ = 'America/Toronto';
});
test.after(() => {
	if (zone === undefined) delete process.env.TZ;
	else process.env.TZ = zone;
});

/** Dec 23, 10:20:30.400 PM in Toronto. */
const now = new Date('2026-12-24T03:20:30.400Z');
const today = '2026-12-23';

test('a new entry starts with the time it is now, and only on today', () => {
	assert.equal(startingTime(today, now), '22:20');
	assert.equal(startingTime('2026-12-19', now), null);
});

test('the starting time is when the entry was opened, to the second, not when it was saved', () => {
	const saved = new Date('2026-12-24T03:41:00.000Z');
	assert.deepEqual(entryMoments(today, '22:20', saved, null, now), {
		createdAt: now.toISOString(),
		writtenAt: saved.toISOString(),
		timeSet: true
	});
});

test('with its time taken off, a new entry sorts by when it is written and has none to show', () => {
	assert.deepEqual(entryMoments(today, null, now), {
		createdAt: now.toISOString(),
		writtenAt: now.toISOString(),
		timeSet: false
	});
});

test('a chosen time moves the entry within its day and records when it was written', () => {
	const moments = entryMoments(today, '15:30', now);
	assert.deepEqual(moments, {
		createdAt: '2026-12-23T20:30:00.000Z',
		writtenAt: now.toISOString(),
		timeSet: true
	});
	assert.equal(chosenTime(moments), '15:30');
});

test('a time can be chosen for another day, across midnight in UTC', () => {
	const moments = entryMoments('2026-12-19', '23:45', now);
	assert.equal(moments.createdAt, '2026-12-20T04:45:00.000Z');
	assert.equal(journeyEntryDateKey(moments.createdAt), '2026-12-19');
	assert.equal(moments.writtenAt, now.toISOString());
});

test('another day without a time keeps the time of day it was written', () => {
	assert.deepEqual(entryMoments('2026-12-19', null, now), {
		createdAt: '2026-12-20T03:20:30.400Z',
		writtenAt: now.toISOString(),
		timeSet: false
	});
});

test('clearing the time goes back to when it was written, on the day it is for', () => {
	const later = new Date('2026-12-26T12:00:00.000Z');
	const sameDay = entryMoments(today, '15:30', now);
	assert.deepEqual(entryMoments(today, null, later, sameDay), {
		createdAt: now.toISOString(),
		writtenAt: now.toISOString(),
		timeSet: false
	});
	const pastDay = entryMoments('2026-12-19', '15:30', now);
	assert.deepEqual(
		entryMoments('2026-12-19', null, later, pastDay),
		entryMoments('2026-12-19', null, now)
	);
});

test('changing the day keeps a chosen time and when it was written', () => {
	const later = new Date('2026-12-26T12:00:00.000Z');
	const moved = entryMoments('2026-12-10', '15:30', later, entryMoments(today, '15:30', now));
	assert.equal(chosenTime(moved), '15:30');
	assert.equal(journeyEntryDateKey(moved.createdAt), '2026-12-10');
	assert.equal(moved.writtenAt, now.toISOString());
});

test('giving a saved entry a time or another day keeps when it was written', () => {
	const later = new Date('2026-12-26T12:00:00.000Z');
	const plain = entryMoments(today, null, now);
	const timed = entryMoments(today, '08:05', later, plain);
	assert.equal(timed.writtenAt, now.toISOString());
	const away = entryMoments('2026-12-01', null, later, plain);
	assert.equal(away.writtenAt, now.toISOString());
	assert.deepEqual(entryMoments(today, null, later, away), plain);
});

test('an entry whose day and time are left alone keeps its moments exactly, in any time zone', () => {
	const photo = {
		createdAt: '2026-12-23T19:12:44+00:00',
		writtenAt: '2026-12-24T03:20:30.4+00:00',
		timeSet: true
	};
	for (const elsewhere of ['America/Toronto', 'Asia/Tokyo', 'Asia/Kolkata']) {
		process.env.TZ = elsewhere;
		const day = journeyEntryDateKey(photo.createdAt);
		assert.deepEqual(entryMoments(day, chosenTime(photo), new Date(), photo), photo);
	}
});

test('a chosen time shows as that moment in another time zone', () => {
	const moments = entryMoments(today, '15:30', now);
	process.env.TZ = 'Asia/Tokyo';
	assert.equal(chosenTime(moments), '05:30');
});

test('moving a photo to another day keeps the seconds it was taken at', () => {
	const photo = {
		createdAt: '2026-12-23T19:12:44.000Z',
		writtenAt: now.toISOString(),
		timeSet: true
	};
	assert.equal(
		entryMoments('2026-12-20', '14:12', now, photo).createdAt,
		'2026-12-20T19:12:44.000Z'
	);
});

test('a picked time keeps the seconds of the moment it came from, and no others', () => {
	const taken = new Date('2026-12-23T19:12:44.000Z');
	assert.equal(pickedMoment(today, '14:12', taken).toISOString(), taken.toISOString());
	assert.equal(pickedMoment(today, '14:13', taken).toISOString(), '2026-12-23T19:13:00.000Z');
});

test('daylight saving: the wall clock is kept, and a skipped time moves to a real one', () => {
	const winter = entryMoments('2026-12-19', '15:30', now);
	const summer = entryMoments('2026-07-01', '15:30', now, winter);
	assert.equal(summer.createdAt, '2026-07-01T19:30:00.000Z');
	// 2:30 AM doesn't happen in Toronto on March 8, 2026.
	assert.equal(timeOfDay(atTime('2026-03-08', '02:30')), '03:30');
	assert.equal(journeyEntryDateKey(atTime('2026-03-08', '02:30').toISOString()), '2026-03-08');
});

test('an entry stored before chosen times existed stays unknown until its time is changed', () => {
	const old = { createdAt: now.toISOString() };
	assert.equal(chosenTime(old), null);
	assert.equal(entryMoments(today, null, now, old).timeSet, undefined);
	assert.equal(entryMoments('2026-12-19', null, now, old).timeSet, undefined);
	assert.equal(entryMoments(today, '09:00', now, old).timeSet, true);
});
