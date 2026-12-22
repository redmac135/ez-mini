import assert from 'node:assert/strict';
import test from 'node:test';
import { locateCities, mergePlaces, parsePlaces, type Place } from '../src/lib/connect/places.ts';
import { PLACES, ZONES } from '@ez/places/data';

// Intent: the device's short city list answers offline, and the API's fuller list fills in
// towns it lacks, such as Mississauga, when online.

const local = parsePlaces(PLACES, ZONES);
const mississauga: Place = {
	label: 'Mississauga, Canada',
	lat: 43.58,
	lon: -79.65,
	zone: 'America/Toronto'
};

test('the short list on the device lacks Mississauga', () => {
	assert.equal(
		local.some((place) => place.label.startsWith('Mississauga')),
		false
	);
});

test('an import finds cities on the device first, then online, and keeps the rest as typed', async () => {
	const asked: string[] = [];
	const found = await locateCities(
		['Toronto, Canada', 'Mississauga, Ontario, Canada', 'Nowhereville'],
		local,
		async (query) => {
			asked.push(query);
			return query === 'Mississauga' ? [mississauga] : [];
		}
	);
	assert.equal(found.get('Toronto, Canada')?.label, 'Toronto, Canada');
	assert.equal(found.get('Mississauga, Ontario, Canada')?.zone, 'America/Toronto');
	assert.equal(found.has('Nowhereville'), false);
	assert.deepEqual(asked, ['Mississauga', 'Nowhereville']);
});

test('offline, an import still places what the device knows', async () => {
	const found = await locateCities(['Toronto, Canada', 'Mississauga, Canada'], local, async () => {
		throw new TypeError('Failed to fetch');
	});
	assert.equal(found.size, 1);
});

test('online answers come first, and a city on both lists shows once', () => {
	const toronto = local.find((place) => place.label === 'Toronto, Canada')!;
	const merged = mergePlaces([toronto], [mississauga, { ...toronto }], 5);
	assert.deepEqual(
		merged.map((place) => place.label),
		['Mississauga, Canada', 'Toronto, Canada']
	);
});
