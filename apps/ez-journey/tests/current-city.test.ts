import assert from 'node:assert/strict';
import test from 'node:test';
import { currentCity } from '../src/lib/journey/places.ts';

// Intent: online, the API's fuller list names towns like Mississauga; offline or when the API
// fails, the short list on the device still names the nearest big city.

const inMississauga = { lat: 43.59, lng: -79.64 };

test('online, the API names the town you are in', async () => {
	const place = await currentCity(inMississauga, async () => ({
		label: 'Mississauga, Canada',
		lat: 43.58,
		lon: -79.65,
		zone: 'America/Toronto'
	}));
	assert.deepEqual(place, { name: 'Mississauga', placeId: null });
});

test('when the API fails, the device list answers', async () => {
	const place = await currentCity(inMississauga, async () => {
		throw new TypeError('Failed to fetch');
	});
	assert.deepEqual(place, { name: 'Toronto', placeId: null });
});

test('no position, no city', async () => {
	assert.equal(await currentCity(null, async () => null), null);
});
