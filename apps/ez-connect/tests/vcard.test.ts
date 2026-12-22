import assert from 'node:assert/strict';
import test from 'node:test';
import {
	bareHandle,
	channelHref,
	instagramValue,
	linkedInName,
	linkedInValue
} from '../src/lib/connect/channels.ts';
import { contactStatus } from '../src/lib/connect/model.ts';
import { emptyContactData, type StoredContact } from '../src/lib/connect/types.ts';
import { nameKey, parseVCards } from '../src/lib/connect/vcard.ts';

const IPHONE = [
	'BEGIN:VCARD',
	'VERSION:3.0',
	'N:Okafor;Maya;;;',
	'FN:Maya Okafor',
	'ORG:Studio Norte;',
	'item1.TEL;type=CELL;type=VOICE;type=pref:(416) 555-0142',
	'TEL;type=CELL:+351 912 345 678',
	'EMAIL;type=INTERNET;type=HOME:maya@example.com',
	'item2.ADR;type=HOME:;;1 Rua Augusta;Lisbon;;1100-053;Portugal',
	'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-09',
	'X-SOCIALPROFILE;type=linkedin:https://www.linkedin.com/in/mayaokafor',
	'URL:mayaokafor.com',
	'NOTE:Met at HBA\\, 2024',
	'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAAAQ',
	' ABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U',
	'END:VCARD',
	'BEGIN:VCARD',
	'VERSION:2.1',
	'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Lindqvist;J=C3=B6rgen;;;',
	'TEL;CELL:07700 900123',
	'BDAY:19900309',
	'END:VCARD',
	'BEGIN:VCARD',
	'VERSION:3.0',
	'TEL:+1 416 555 0199',
	'END:VCARD'
].join('\r\n');

test('a contacts file becomes people with their numbers, email, city and links', () => {
	const [maya, jorgen, ...rest] = parseVCards(IPHONE, 'CA');
	assert.equal(rest.length, 0, 'a card with no name is skipped');
	assert.equal(maya!.firstName, 'Maya');
	assert.equal(maya!.lastName, 'Okafor');
	assert.equal(maya!.company, 'Studio Norte');
	assert.equal(maya!.city, 'Lisbon, Portugal');
	assert.equal(maya!.birthday, '03-09');
	assert.equal(maya!.notes, 'Met at HBA, 2024');
	const channels = maya!.channels.map((channel) => `${channel.type} ${channel.value}`);
	assert.deepEqual(channels, [
		'phone +1 (416) 555-0142',
		'phone +351 912 345 678',
		'email maya@example.com',
		'linkedin in/mayaokafor',
		'website mayaokafor.com'
	]);
	assert.equal(maya!.pinnedChannelId, maya!.channels[0]!.id);
	assert.equal(maya!.checkInDays, null);
	assert.equal(maya!.meetupDays, null);
	assert.equal(jorgen!.firstName, 'Jörgen');
	assert.equal(jorgen!.birthday, '1990-03-09');
	// A number saved without its code is read as one from your own country.
	assert.equal(jorgen!.channels.length, 1);
	assert.equal(jorgen!.channels[0]!.type, 'phone');
	assert.equal(nameKey({ firstName: ' Maya ', lastName: 'OKAFOR' }), 'maya okafor');
});

test('websites, LinkedIn and Instagram open the right page', () => {
	assert.equal(
		channelHref({ type: 'website', value: 'mayaokafor.com' }),
		'https://mayaokafor.com/'
	);
	assert.equal(channelHref({ type: 'website', value: 'javascript:alert(1)' }), null);
	assert.equal(
		channelHref({ type: 'linkedin', value: 'mayaokafor' }),
		'https://www.linkedin.com/in/mayaokafor'
	);
	assert.equal(
		channelHref({ type: 'linkedin', value: 'in/mayaokafor' }),
		'https://www.linkedin.com/in/mayaokafor'
	);
	assert.equal(
		channelHref({ type: 'linkedin', value: 'linkedin.com/in/mayaokafor/' }),
		'https://www.linkedin.com/in/mayaokafor'
	);
	assert.equal(
		channelHref({ type: 'linkedin', value: 'https://www.linkedin.com/company/studio-norte' }),
		'https://www.linkedin.com/company/studio-norte'
	);
	// The field shows a fixed "in/", so a pasted profile link is saved as its name.
	assert.equal(linkedInValue('https://www.linkedin.com/in/maya-okafor/?trk=x'), 'in/maya-okafor');
	assert.equal(linkedInValue(' in/maya '), 'in/maya');
	assert.equal(linkedInName('in/maya-okafor'), 'maya-okafor');
	assert.equal(linkedInValue(''), '');
	assert.equal(channelHref({ type: 'linkedin', value: 'https://evil.example/in/x' }), null);
	assert.equal(
		channelHref({ type: 'instagram', value: '@maya.okafor' }),
		'https://instagram.com/maya.okafor'
	);
	assert.equal(instagramValue('@@maya.okafor '), '@maya.okafor');
	assert.equal(instagramValue(''), '');
	assert.equal(bareHandle('@maya'), 'maya');
});

test('someone you meet regularly is never due, though their goals stay set', () => {
	const contact: StoredContact = {
		id: 'c1',
		userId: 'anonymous',
		kind: 'contact',
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T00:00:00Z',
		deletedAt: null,
		lastSyncedAt: null,
		data: { ...emptyContactData(), firstName: 'Ana', meetsRegularly: true }
	};
	const status = contactStatus(contact, [], '2026-12-22');
	assert.equal(status.overdue, false);
	assert.equal(status.checkIn.intervalDays, 90);
	assert.equal(status.checkIn.dueOn, null);
	assert.equal(status.nextDueOn, null);
	const usual = contactStatus(
		{ ...contact, data: { ...contact.data, meetsRegularly: false } },
		[],
		'2026-12-22'
	);
	assert.equal(usual.overdue, true);
});
