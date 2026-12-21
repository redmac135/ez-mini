import assert from 'node:assert/strict';
import test from 'node:test';
import { cadenceDays, cadenceOf, describeCadence } from '../src/lib/connect/cadence.ts';
import {
	MAP_HEIGHT,
	MAP_WIDTH,
	distanceKm,
	findPlace,
	formatDistance,
	parsePlaces,
	projectToMap,
	searchPlaces
} from '../src/lib/connect/places.ts';
import { PLACES, ZONES } from '../src/lib/connect/places-data.ts';

const places = parsePlaces(PLACES, ZONES);

test('the city list has thousands of cities, each with a position', () => {
	assert.ok(places.length > 7000);
	for (const place of places) {
		assert.ok(place.label.includes(', '), place.label);
		assert.ok(Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180, place.label);
	}
	const lisbon = places.find((place) => place.label === 'Lisbon, Portugal');
	assert.equal(lisbon?.zone, 'Europe/Lisbon');
});

test('city search finds the start of a name first, biggest cities first, ignoring accents', () => {
	assert.equal(searchPlaces(places, 'lisb')[0]?.label, 'Lisbon, Portugal');
	assert.equal(searchPlaces(places, 'london')[0]?.label, 'London, UK');
	assert.ok(searchPlaces(places, 'london').some((place) => place.label === 'London, Canada'));
	assert.equal(searchPlaces(places, 'sao paulo')[0]?.label, 'São Paulo, Brazil');
	assert.ok(searchPlaces(places, 'paulo').some((place) => place.label === 'São Paulo, Brazil'));
	assert.equal(searchPlaces(places, 'tor', 3).length, 3);
	assert.deepEqual(searchPlaces(places, '  '), []);
});

test('a typed city is matched to the place it most likely means', () => {
	assert.equal(findPlace(places, 'lisbon, portugal')?.label, 'Lisbon, Portugal');
	assert.equal(findPlace(places, 'London')?.label, 'London, UK');
	assert.equal(findPlace(places, 'London, Canada')?.label, 'London, Canada');
	assert.equal(findPlace(places, 'Toronto, ON, Canada')?.label, 'Toronto, Canada');
	assert.equal(findPlace(places, 'Nowhere Town'), null);
	assert.equal(findPlace(places, ''), null);
});

test('distances are great-circle kilometres, rounded for the list', () => {
	const toronto = findPlace(places, 'Toronto')!;
	const london = findPlace(places, 'London')!;
	const km = distanceKm(toronto, london);
	assert.ok(km > 5600 && km < 5800, String(km));
	assert.equal(formatDistance(12), 'near you');
	assert.equal(formatDistance(553), '550 km');
	assert.equal(formatDistance(5712), '5,700 km');
});

test('the map projection keeps every city on the 960-wide map, west to east', () => {
	const at = (name: string) => projectToMap(findPlace(places, name)!);
	const vancouver = at('Vancouver');
	const london = at('London');
	const tokyo = at('Tokyo');
	assert.ok(vancouver.x < london.x && london.x < tokyo.x);
	assert.ok(Math.abs(london.x - MAP_WIDTH / 2) < 2);
	for (const point of [vancouver, london, tokyo, at('Sydney'), at('Reykjavik')]) {
		assert.ok(point.x >= 0 && point.x <= MAP_WIDTH && point.y >= 0 && point.y <= MAP_HEIGHT);
	}
});

test('goal cadences round-trip through days, keeping the old preset day counts', () => {
	assert.equal(cadenceDays({ count: 3, unit: 'months' }), 90);
	assert.equal(cadenceDays({ count: 6, unit: 'months' }), 182);
	assert.equal(cadenceDays({ count: 6, unit: 'weeks' }), 42);
	assert.equal(cadenceDays({ count: 2, unit: 'years' }), 730);
	assert.equal(cadenceDays({ count: 18, unit: 'months' }), 548);
	for (const days of [14, 30, 42, 90, 182, 365, 548, 730]) {
		assert.equal(cadenceDays(cadenceOf(days)), days, String(days));
	}
	assert.deepEqual(cadenceOf(42), { count: 6, unit: 'weeks' });
	assert.equal(describeCadence(30), 'monthly');
	assert.equal(describeCadence(365), 'yearly');
	assert.equal(describeCadence(42), 'every 6 weeks');
	assert.equal(describeCadence(90), 'every 3 months');
});
