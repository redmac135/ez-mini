import assert from 'node:assert/strict';
import test from 'node:test';
import * as phone from '../src/lib/connect/phone.ts';
import * as tags from '../src/lib/connect/tags.ts';
import { emptyContactData, type StoredContact } from '../src/lib/connect/types.ts';

function format(iso: string, digits: string) {
	return phone.formatPhone(phone.phoneCountry(iso), digits);
}

function read(text: string, iso: string) {
	return phone.readPhone(text, iso);
}

test('numbers are spaced the way each country writes them', () => {
	assert.equal(format('CA', '6475550142'), '+1 (647) 555-0142');
	assert.equal(format('HK', '51234567'), '+852 5123 4567');
	assert.equal(format('PT', '912345678'), '+351 912 345 678');
	assert.equal(format('GB', '7700900123'), '+44 7700 900123');
	assert.equal(format('CA', ''), '');
	// Part-way through typing.
	assert.equal(format('CA', '647'), '+1 647');
	assert.equal(format('CA', '6475'), '+1 (647) 5');
	assert.equal(format('CA', '647555'), '+1 (647) 555');
	assert.equal(format('CA', '6475550'), '+1 (647) 555-0');
	// Extra digits stay on the last group rather than being cut off.
	assert.equal(format('DE', '15112345678'), '+49 151 1234 5678');
});

test('a typed + code picks the country, and the current country wins a shared +1', () => {
	assert.deepEqual(read('+852 5123 4567', 'CA'), { iso: 'HK', digits: '51234567' });
	assert.deepEqual(read('+1 416 555 0142', 'CA'), { iso: 'CA', digits: '4165550142' });
	assert.deepEqual(read('+1 416 555 0142', 'HK'), { iso: 'US', digits: '4165550142' });
	assert.deepEqual(read('+351912000000', 'CA'), { iso: 'PT', digits: '912000000' });
	assert.deepEqual(read('0044 7700 900123', 'CA'), { iso: 'GB', digits: '7700900123' });
});

test('a number typed without a code belongs to the current country', () => {
	assert.deepEqual(read('(647) 555-0142', 'CA'), { iso: 'CA', digits: '6475550142' });
	assert.deepEqual(read('1 647 555 0142', 'CA'), { iso: 'CA', digits: '6475550142' });
	assert.deepEqual(read('07700 900123', 'GB'), { iso: 'GB', digits: '7700900123' });
	assert.deepEqual(read('06 1234 5678', 'IT'), { iso: 'IT', digits: '0612345678' });
	assert.deepEqual(read('64755501429999', 'CA'), { iso: 'CA', digits: '6475550142' });
});

test('saved numbers show spaced; anything else shows as typed', () => {
	assert.equal(phone.displayPhone('+16475550142'), '+1 (647) 555-0142');
	assert.equal(phone.displayPhone('+852 51234567'), '+852 5123 4567');
	assert.equal(phone.displayPhone('maya@example.com'), 'maya@example.com');
	assert.equal(phone.displayPhone('647 555 0142'), '647 555 0142');
	assert.equal(phone.isPhoneLike('+1 (647) 555-0142'), true);
	assert.equal(phone.isPhoneLike('@maya'), false);
});

test('a new number starts in the country of the device time zone', () => {
	assert.equal(phone.homePhoneCountry('America/Toronto', 'en-US'), 'CA');
	assert.equal(phone.homePhoneCountry('Asia/Hong_Kong', 'en-CA'), 'HK');
	assert.equal(phone.homePhoneCountry('America/Chicago', 'en'), 'US');
	assert.equal(phone.homePhoneCountry('Etc/UTC', 'en-GB'), 'GB');
	assert.equal(phone.homePhoneCountry(null, null), 'US');
});

function isos(query: string) {
	return phone.searchPhoneCountries(query).map((country) => country.iso);
}

test('countries can be found by name or code', () => {
	assert.deepEqual(isos('hong'), ['HK']);
	assert.ok(isos('+852').includes('HK'));
	assert.ok(isos('1').includes('CA'));
});

function contact(list: string[]): StoredContact {
	return {
		id: crypto.randomUUID(),
		userId: 'anonymous',
		kind: 'contact',
		createdAt: '2026-12-01T00:00:00Z',
		updatedAt: '2026-12-01T00:00:00Z',
		deletedAt: null,
		lastSyncedAt: null,
		data: { ...emptyContactData(), firstName: 'A', tags: list }
	};
}

test('tags are counted across contacts, ignoring case', () => {
	const people = [contact(['hba', 'climbing']), contact(['HBA']), contact(['close friends'])];
	const counts = tags.tagCounts(people).map((tag) => `${tag.name} ${tag.count}`);
	assert.deepEqual(counts, ['hba 2', 'climbing 1', 'close friends 1']);
	assert.equal(tags.hasTag({ tags: ['HBA'] }, 'hba'), true);
	assert.equal(tags.hasTag({}, 'hba'), false);
});

test('adding a tag reuses its existing spelling and skips repeats', () => {
	const known: tags.TagCount[] = [{ name: 'hba', count: 3 }];
	assert.deepEqual(tags.addTag([], ' HBA ', known), ['hba']);
	assert.deepEqual(tags.addTag(['hba'], 'Hba', known), ['hba']);
	assert.deepEqual(tags.addTag(['hba'], ' close  friends ', known), ['hba', 'close friends']);
	assert.deepEqual(tags.addTag(['hba'], '   ', known), ['hba']);
	assert.equal(tags.cleanTag('x'.repeat(60)).length, 40);
});

const KNOWN: tags.TagCount[] = [
	{ name: 'hba', count: 4 },
	{ name: 'close friends', count: 3 },
	{ name: 'climbing', count: 2 }
];

function suggested(chosen: string[], typed: string) {
	return tags.suggestTags(KNOWN, chosen, typed).map((tag) => tag.name);
}

test('suggestions put tags that start with what was typed first', () => {
	assert.deepEqual(suggested([], 'cl'), ['close friends', 'climbing']);
	assert.deepEqual(suggested([], 'b'), ['hba', 'climbing']);
	assert.deepEqual(suggested(['hba'], ''), ['close friends', 'climbing']);
});
