import assert from 'node:assert/strict';
import test from 'node:test';
import { nearestPlace, parsePlaces, shortPlaceName } from '../src/index.ts';
import { PLACES, ZONES } from '../src/places-data.ts';

// Intent: journey names the city you're in from the shared list, with no lookup service.

const places = parsePlaces(PLACES, ZONES);

test('a spot downtown is in Toronto', () => {
	const place = nearestPlace(places, { lat: 43.6475, lon: -79.4135 });
	assert.ok(place);
	assert.equal(shortPlaceName(place), 'Toronto');
});

test('the middle of the ocean is in no city', () => {
	assert.equal(nearestPlace(places, { lat: 30, lon: -40 }), null);
});
