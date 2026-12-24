import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { currentPosition, type PositionOptions } from '../src/lib/journey/places.ts';

// Intent: allowing location gives a position even when the first request fails, because the
// device asks for itself or takes long. When there really is none, the reason comes back.

const REFUSED = 1;
const UNAVAILABLE = 2;
const TIMED_OUT = 3;
const TORONTO = { lat: 43.65, lng: -79.38 };

// A position is kept for ten minutes, so each test runs an hour after the last.
const realNow = Date.now;
let hours = 0;
beforeEach(() => {
	hours += 1;
	const offset = hours * 3_600_000;
	Date.now = () => realNow() + offset;
});
afterEach(() => {
	Date.now = realNow;
});

/** A browser that gives these answers in turn, then repeats the last one. */
function browser(answers: Array<number | typeof TORONTO>, permission: PermissionState | null) {
	const asked = { count: 0 };
	return {
		asked,
		options: {
			geolocation: {
				getCurrentPosition(success, failure) {
					const answer = answers[Math.min(asked.count, answers.length - 1)]!;
					asked.count += 1;
					setTimeout(() => {
						if (typeof answer === 'number') {
							failure?.({ code: answer } as GeolocationPositionError);
						} else {
							success({
								coords: { latitude: answer.lat, longitude: answer.lng }
							} as GeolocationPosition);
						}
					}, 1);
				}
			},
			permission: async () => permission,
			keepTryingMs: 60,
			pauseMs: 5
		} satisfies PositionOptions
	};
}

test('a first request that times out is made again', async () => {
	const { asked, options } = browser([TIMED_OUT, TORONTO], 'granted');
	assert.deepEqual(await currentPosition(options), { position: TORONTO, problem: null });
	assert.equal(asked.count, 2);
});

test('allowed in the browser while the device still asks: it waits for the device', async () => {
	const { options } = browser([REFUSED, REFUSED, UNAVAILABLE, TORONTO], 'granted');
	assert.deepEqual(await currentPosition(options), { position: TORONTO, problem: null });
});

test('a device that never gives a position ends with the reason', async () => {
	const off = browser([REFUSED], 'granted');
	assert.deepEqual(await currentPosition(off.options), { position: null, problem: 'refused' });
	assert.ok(off.asked.count > 1);
	const none = browser([UNAVAILABLE], 'granted');
	assert.deepEqual(await currentPosition(none.options), {
		position: null,
		problem: 'unavailable'
	});
});

test('saying no is final, and an old no is told apart from a new one', async () => {
	const fresh = browser([REFUSED], 'prompt');
	assert.deepEqual(await currentPosition(fresh.options), { position: null, problem: 'refused' });
	assert.equal(fresh.asked.count, 1);
	const standing = browser([REFUSED], 'denied');
	assert.deepEqual(await currentPosition(standing.options), {
		position: null,
		problem: 'blocked'
	});
	assert.equal(standing.asked.count, 1);
});

test('two entries opened in a row share one request', async () => {
	const { asked, options } = browser([TORONTO], 'granted');
	const [first, second] = await Promise.all([currentPosition(options), currentPosition(options)]);
	assert.deepEqual(first, second);
	assert.equal(asked.count, 1);
});
