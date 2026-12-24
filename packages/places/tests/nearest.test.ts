import assert from 'node:assert/strict';
import test from 'node:test';
import {
	nearestPlace,
	parsePlaces,
	searchPlaces,
	shortPlaceName,
	zonePlace
} from '../src/index.ts';
import { PLACES, ZONES } from '../src/places-data.ts';

// Intent: journey names the city you're in from the shared list, with no lookup service, and lists
// places near you first when you search.

const places = parsePlaces(PLACES, ZONES);

test('a spot downtown is in Toronto', () => {
	const place = nearestPlace(places, { lat: 43.6475, lon: -79.4135 });
	assert.ok(place);
	assert.equal(shortPlaceName(place), 'Toronto');
});

test('the middle of the ocean is in no city', () => {
	assert.equal(nearestPlace(places, { lat: 30, lon: -40 }), null);
});

const toronto = { lat: 43.65, lon: -79.38 };
const search = (query: string, near: { lat: number; lon: number } | null, limit = 5) =>
	searchPlaces(places, query, limit, near).map(({ label }) => label);

test('London is the one near you, and the famous one stays in the list', () => {
	assert.deepEqual(search('london', toronto).slice(0, 2), ['London, Canada', 'London, UK']);
	assert.equal(search('london', { lat: 51.5, lon: -0.1 })[0], 'London, UK');
	assert.equal(search('london', null)[0], 'London, UK');
	// Vancouver is far from London, Ontario, but in the same country.
	assert.equal(search('london', { lat: 49.28, lon: -123.12 })[0], 'London, Canada');
});

test('a typed country decides, wherever you are', () => {
	assert.deepEqual(search('London, UK', toronto), ['London, UK']);
	assert.equal(search('paris', toronto)[0], 'Paris, France');
});

test('near places come first while typing, with room kept for the biggest match', () => {
	const found = search('ha', toronto);
	assert.equal(found[0], 'Hamilton, Canada');
	assert.equal(found.length, 5);
	assert.ok(found.includes(search('ha', null)[0]));
	assert.equal(new Set(found).size, found.length);
});

test('a time zone gives a rough place to search from', () => {
	assert.equal(zonePlace(places, 'America/Toronto')?.label, 'Toronto, Canada');
	assert.equal(zonePlace(places, 'Nowhere/Else'), null);
});
