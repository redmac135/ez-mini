import assert from 'node:assert/strict';
import test from 'node:test';
import {
	displayPhone,
	formatPhone,
	homePhoneCountry,
	isPhoneLike,
	phoneCountry,
	readPhone,
	searchPhoneCountries
} from '../src/lib/connect/phone.ts';
import {
	addTag,
	cleanTag,
	hasTag,
	suggestTags,
	tagCounts,
	type TagCount
} from '../src/lib/connect/tags.ts';
import { emptyContactData, type StoredContact } from '../src/lib/connect/types.ts';

test('numbers are spaced the way each country writes them', () => {
	assert.equal(formatPhone(phoneCountry('CA'), '6475550142'), '+1 (647) 555-0142');
	assert.equal(formatPhone(phoneCountry('HK'), '51234567'), '+852 5123 4567');
	assert.equal(formatPhone(phoneCountry('PT'), '912345678'), '+351 912 345 678');
	assert.equal(formatPhone(phoneCountry('GB'), '7700900123'), '+44 7700 900123');
	assert.equal(formatPhone(phoneCountry('CA'), ''), '');
	// Part-way through typing.
	assert.equal(formatPhone(phoneCountry('CA'), '647'), '+1 647');
	assert.equal(formatPhone(phoneCountry('CA'), '6475'), '+1 (647) 5');
	assert.equal(formatPhone(phoneCountry('CA'), '647555'), '+1 (647) 555');
	assert.equal(formatPhone(phoneCountry('CA'), '6475550'), '+1 (647) 555-0');
	// Extra digits stay on the last group rather than being cut off.
	assert.equal(formatPhone(phoneCountry('DE'), '15112345678'), '+49 151 1234 5678');
});

test('a typed + code picks the country, and the current country wins a shared +1', () => {
	assert.deepEqual(readPhone('+852 5123 4567', 'CA'), { iso: 'HK', digits: '51234567' });
	assert.deepEqual(readPhone('+1 416 555 0142', 'CA'), { iso: 'CA', digits: '4165550142' });
	assert.deepEqual(readPhone('+1 416 555 0142', 'HK'), { iso: 'US', digits: '4165550142' });
	assert.deepEqual(readPhone('+351912000000', 'CA'), { iso: 'PT', digits: '912000000' });
	assert.deepEqual(readPhone('0044 7700 900123', 'CA'), { iso: 'GB', digits: '7700900123' });
});

test('a number typed without a code belongs to the current country', () => {
	assert.deepEqual(readPhone('(647) 555-0142', 'CA'), { iso: 'CA', digits: '6475550142' });
	assert.deepEqual(readPhone('1 647 555 0142', 'CA'), { iso: 'CA', digits: '6475550142' });
	assert.deepEqual(readPhone('07700 900123', 'GB'), { iso: 'GB', digits: '7700900123' });
	assert.deepEqual(readPhone('06 1234 5678', 'IT'), { iso: 'IT', digits: '0612345678' });
	assert.deepEqual(readPhone('64755501429999', 'CA'), { iso: 'CA', digits: '6475550142' });
});

test('saved numbers show spaced; anything else shows as typed', () => {
	assert.equal(displayPhone('+16475550142'), '+1 (647) 555-0142');
	assert.equal(displayPhone('+852 51234567'), '+852 5123 4567');
	assert.equal(displayPhone('maya@example.com'), 'maya@example.com');
	assert.equal(displayPhone('647 555 0142'), '647 555 0142');
	assert.equal(isPhoneLike('+1 (647) 555-0142'), true);
	assert.equal(isPhoneLike('@maya'), false);
});

test('a new number starts in the country of the device time zone', () => {
	assert.equal(homePhoneCountry('America/Toronto', 'en-US'), 'CA');
	assert.equal(homePhoneCountry('Asia/Hong_Kong', 'en-CA'), 'HK');
	assert.equal(homePhoneCountry('America/Chicago', 'en'), 'US');
	assert.equal(homePhoneCountry('Etc/UTC', 'en-GB'), 'GB');
	assert.equal(homePhoneCountry(null, null), 'US');
});

test('countries can be found by name or code', () => {
	assert.deepEqual(searchPhoneCountries('hong').map((country) => country.iso), ['HK']);
	assert.ok(searchPhoneCountries('+852').some((country) => country.iso === 'HK'));
	assert.ok(searchPhoneCountries('1').some((country) => country.iso === 'CA'));
});

function contact(tags: string[]): StoredContact {
	return {
		id: crypto.randomUUID(),
		userId: 'anonymous',
		kind: 'contact',
		createdAt: '2026-12-01T00:00:00Z',
		updatedAt: '2026-12-01T00:00:00Z',
		deletedAt: null,
		lastSyncedAt: null,
		data: { ...emptyContactData(), firstName: 'A', tags }
	};
}

test('tags are counted across contacts, ignoring case', () => {
	const people = [contact(['hba', 'climbing']), contact(['HBA']), contact(['close friends'])];
	const counts = tagCounts(people).map((tag) => `${tag.name} ${tag.count}`);
	assert.deepEqual(counts, ['hba 2', 'climbing 1', 'close friends 1']);
	assert.equal(hasTag({ tags: ['HBA'] }, 'hba'), true);
	assert.equal(hasTag({}, 'hba'), false);
});

test('adding a tag reuses its existing spelling and skips repeats', () => {
	const known: TagCount[] = [{ name: 'hba', count: 3 }];
	assert.deepEqual(addTag([], ' HBA ', known), ['hba']);
	assert.deepEqual(addTag(['hba'], 'Hba', known), ['hba']);
	assert.deepEqual(addTag(['hba'], '  close   friends ', known), ['hba', 'close friends']);
	assert.deepEqual(addTag(['hba'], '   ', known), ['hba']);
	assert.equal(cleanTag('x'.repeat(60)).length, 40);
});

test('suggestions put tags that start with what was typed first', () => {
	const hba = { name: 'hba', count: 4 };
	const close = { name: 'close friends', count: 3 };
	const climbing = { name: 'climbing', count: 2 };
	const known: TagCount[] = [hba, close, climbing];
	const names = (chosen: string[], typed: string) =>
		suggestTags(known, chosen, typed).map((tag) => tag.name);
	assert.deepEqual(names([], 'cl'), ['close friends', 'climbing']);
	assert.deepEqual(names([], 'b'), ['hba', 'climbing']);
	assert.deepEqual(names(['hba'], ''), ['close friends', 'climbing']);
});
