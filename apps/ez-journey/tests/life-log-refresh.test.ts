import test from 'node:test';
import assert from 'node:assert/strict';
import { createLifeLogRefresher } from '../src/lib/journey/life-log-refresh';
import type { LifeLogSnapshot } from '../src/lib/journey/life-log';

// Intent: rows from repeat and connect show as soon as any read brings them, an older answer never
// replaces a newer one, and coming back to journey reads again without reading twice.

const snapshot = (count: number): LifeLogSnapshot => ({
	habits: [],
	completions: [
		{
			habit_id: 'gym',
			completed_on: '2026-12-24',
			count,
			created_at: '2026-12-24T12:00:00Z',
			updated_at: '2026-12-24T12:00:00Z'
		}
	],
	records: [],
	fetchedAt: new Date().toISOString()
});

/** A refresher whose reads wait until the test answers them, on a clock the test moves. */
function setup() {
	const reads: Array<{
		resolve: (value: LifeLogSnapshot | null) => void;
		reject: (reason: unknown) => void;
	}> = [];
	const counts: number[] = [];
	const state = {
		time: 0,
		userId: 'user-a' as string | null,
		shown: null as LifeLogSnapshot | null
	};
	const refresher = createLifeLogRefresher({
		read() {
			let resolve!: (value: LifeLogSnapshot | null) => void;
			let reject!: (reason: unknown) => void;
			const promise = new Promise<LifeLogSnapshot | null>((yes, no) => {
				resolve = yes;
				reject = no;
			});
			reads.push({ resolve, reject });
			return promise;
		},
		getUserId: () => state.userId,
		getShown: () => state.shown,
		show(next) {
			state.shown = next;
			counts.push(next.completions[0].count);
		},
		now: () => state.time
	});
	return { refresher, reads, counts, state };
}

test('reasons to read that come together read once, and a later one reads again', async () => {
	const { refresher, reads, state } = setup();
	void refresher.refresh();
	void refresher.refresh();
	state.time = 300;
	void refresher.refresh();
	assert.equal(reads.length, 1);
	state.time = 1000;
	void refresher.refresh();
	assert.equal(reads.length, 2);
});

test('the first answer shows without waiting for a later read, and never replaces it', async () => {
	const { refresher, reads, counts, state } = setup();
	const first = refresher.refresh();
	state.time = 2000;
	const second = refresher.refresh();
	state.time = 4000;
	const third = refresher.refresh();
	reads[0].resolve(snapshot(1));
	await first;
	assert.deepEqual(counts, [1]);
	reads[2].resolve(snapshot(3));
	await third;
	reads[1].resolve(snapshot(2));
	await second;
	assert.deepEqual(counts, [1, 3]);
});

test('an answer with the same rows changes nothing on screen', async () => {
	const { refresher, reads, counts, state } = setup();
	const first = refresher.refresh();
	reads[0].resolve(snapshot(1));
	await first;
	state.time = 30_000;
	const second = refresher.refresh();
	reads[1].resolve(snapshot(1));
	await second;
	assert.deepEqual(counts, [1]);
});

test('a failed read keeps the rows, and the next reason reads again at once', async () => {
	const { refresher, reads, counts } = setup();
	const first = refresher.refresh();
	reads[0].reject(new Error('offline'));
	await first;
	assert.deepEqual(counts, []);
	const second = refresher.refresh();
	assert.equal(reads.length, 2);
	reads[1].resolve(snapshot(2));
	await second;
	assert.deepEqual(counts, [2]);
});

test('signed out reads nothing, and an answer for another account is dropped', async () => {
	const { refresher, reads, counts, state } = setup();
	const first = refresher.refresh();
	state.userId = 'user-b';
	const second = refresher.refresh();
	assert.equal(reads.length, 2);
	reads[1].resolve(snapshot(2));
	reads[0].resolve(snapshot(1));
	await Promise.all([first, second]);
	assert.deepEqual(counts, [2]);
	state.userId = null;
	state.time = 60_000;
	await refresher.refresh();
	assert.equal(reads.length, 2);
});
