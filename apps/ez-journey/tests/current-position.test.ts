import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { currentPosition, type PositionOptions } from '../src/lib/journey/places.ts';

// Intent: allowing location gives a position even when the first request fails, because the
// device asks for itself or takes long. When there really is none, the reason comes back.

const REFUSED = 1;
const UNAVAILABLE = 2;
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
function browser(answers: Array<number | typeof TORONTO>, state: PermissionState) {
	const asked = { count: 0, timeouts: [] as number[] };
	const site = { state, onchange: null as PermissionStatus['onchange'] };
	/** Runs before each answer, while the browser's prompt is up. */
	const prompt = { wait: async () => {} };
	return {
		asked,
		site,
		prompt,
		options: {
			geolocation: {
				getCurrentPosition(success, failure, options) {
					const answer = answers[Math.min(asked.count, answers.length - 1)]!;
					asked.count += 1;
					asked.timeouts.push(options?.timeout ?? Infinity);
					void prompt.wait().then(() => {
						if (typeof answer === 'number') {
							failure?.({ code: answer } as GeolocationPositionError);
						} else {
							success({
								coords: { latitude: answer.lat, longitude: answer.lng }
							} as GeolocationPosition);
						}
					});
				}
			},
			permission: async () => site,
			limitMs: 200,
			pauseMs: 10
		} satisfies PositionOptions
	};
}

test('a first request that fails is made again, in the time that is left', async () => {
	const { asked, options } = browser([UNAVAILABLE, TORONTO], 'granted');
	assert.deepEqual(await currentPosition(options), { position: TORONTO, problem: null });
	assert.equal(asked.count, 2);
	assert.equal(asked.timeouts[0], 200);
	assert.ok(asked.timeouts[1]! <= 190);
});

test('allowed in the browser while the device still asks: it waits for the device', async () => {
	const { options } = browser([REFUSED, REFUSED, UNAVAILABLE, TORONTO], 'granted');
	assert.deepEqual(await currentPosition(options), { position: TORONTO, problem: null });
});

test('it stops at the limit and gives the reason', async () => {
	const off = browser([REFUSED], 'granted');
	const startedAt = realNow();
	assert.deepEqual(await currentPosition(off.options), { position: null, problem: 'refused' });
	assert.ok(off.asked.count > 1);
	assert.ok(realNow() - startedAt < 1000);
	const none = browser([UNAVAILABLE], 'granted');
	assert.deepEqual(await currentPosition(none.options), {
		position: null,
		problem: 'unavailable'
	});
});

test('saying no is final', async () => {
	const { asked, options } = browser([REFUSED], 'denied');
	assert.deepEqual(await currentPosition(options), { position: null, problem: 'refused' });
	assert.equal(asked.count, 1);
});

test('time spent on the browser prompt does not use up the limit', async () => {
	const { site, prompt, options } = browser([REFUSED, TORONTO], 'prompt');
	prompt.wait = async () => {
		prompt.wait = async () => {};
		await new Promise((resolve) => setTimeout(resolve, 300));
		site.state = 'granted';
		site.onchange?.call(site as unknown as PermissionStatus, new Event('change'));
	};
	assert.deepEqual(await currentPosition(options), { position: TORONTO, problem: null });
});

test('two entries opened in a row share one request', async () => {
	const { asked, options } = browser([TORONTO], 'granted');
	const [first, second] = await Promise.all([currentPosition(options), currentPosition(options)]);
	assert.deepEqual(first, second);
	assert.equal(asked.count, 1);
});
