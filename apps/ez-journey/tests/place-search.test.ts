import assert from 'node:assert/strict';
import test from 'node:test';
import {
	commonPlaces,
	findCities,
	findMoreCities,
	matchPlaces,
	withoutCities
} from '../src/lib/journey/places.ts';

// Intent: the place picker works signed out and offline from the city list, offers the places the
// account's own entries use most, and doesn't list a city twice when Google knows it too.

const entry = (day: number, place: string | null, placeId: string | null = null) => ({
	createdAt: `2026-12-${String(day).padStart(2, '0')}T12:00:00.000Z`,
	place,
	placeId
});

test('the most used places come first, then the latest', () => {
	const places = commonPlaces([
		entry(1, 'Home'),
		entry(2, 'home ', 'google-home'),
		entry(3, 'Office'),
		entry(4, 'Cafe'),
		entry(5, null)
	]);
	assert.deepEqual(places, [
		{ name: 'home', placeId: 'google-home' },
		{ name: 'Cafe', placeId: null },
		{ name: 'Office', placeId: null }
	]);
});

test('only the latest hundred entries with a place count', () => {
	const old = Array.from({ length: 150 }, () => entry(1, 'Old home'));
	const recent = Array.from({ length: 100 }, () => entry(2, 'New home'));
	assert.deepEqual(commonPlaces([...old, ...recent]), [{ name: 'New home', placeId: null }]);
});

test('typing the start of any word finds a place you use', () => {
	const places = [
		{ name: 'Home', placeId: null },
		{ name: 'Café Pamenar', placeId: 'a' }
	];
	assert.deepEqual(matchPlaces(places, 'ho'), [places[0]]);
	assert.deepEqual(matchPlaces(places, 'pam'), [places[1]]);
	assert.deepEqual(matchPlaces(places, 'cafe'), [places[1]]);
	assert.deepEqual(matchPlaces(places, ''), []);
});

test('cities come from the device, with the API adding towns', async () => {
	const [first] = await findCities('lisb');
	assert.equal(first?.label, 'Lisbon, Portugal');
	const town = { label: 'Mississauga, Canada', lat: 43.58, lon: -79.65, zone: null };
	const more = await findMoreCities('missi', undefined, async () => [town]);
	assert.equal(more?.[0]?.label, 'Mississauga, Canada');
	assert.equal(
		await findMoreCities('missi', undefined, async () => {
			throw new TypeError('Failed to fetch');
		}),
		null
	);
});

test('a city already listed is left out of the Google results', () => {
	const cities = [
		{ label: 'Toronto, Canada', lat: 0, lon: 0, zone: null },
		{ label: 'London, Ontario, Canada', lat: 0, lon: 0, zone: null }
	];
	const google = [
		{ placeId: '1', name: 'Toronto', detail: 'ON, Canada' },
		{ placeId: '2', name: 'Toronto', detail: 'OH, USA' },
		{ placeId: '3', name: 'London', detail: 'ON, Canada' },
		{ placeId: '4', name: 'Toronto Zoo', detail: 'Toronto, ON, Canada' }
	];
	assert.deepEqual(
		withoutCities(google, cities).map(({ placeId }) => placeId),
		['2', '3', '4']
	);
});
