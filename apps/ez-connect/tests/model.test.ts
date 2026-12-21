import assert from 'node:assert/strict';
import test from 'node:test';
import {
	addDays,
	daysBetween,
	formatInterval,
	formatSpan,
	isDayKey,
	nextBirthday,
	parseBirthday
} from '../src/lib/connect/dates.ts';
import {
	alphabeticalSections,
	contactStatus,
	contactStatuses,
	countedInteractions,
	distanceSections,
	initials,
	matchesQuery,
	matchingGroups,
	nextUpSections,
	orderedChannels,
	parseContactSort,
	searchCompanions,
	sectionLetter,
	splitName,
	suggestCompanions,
	upcomingItems
} from '../src/lib/connect/model.ts';
import {
	cleanContactData,
	createContact,
	createInteraction,
	deleteContactWithInteractions,
	snoozeContact
} from '../src/lib/connect/records.ts';
import {
	emptyContactData,
	type ContactData,
	type StoredContact,
	type StoredInteraction
} from '../src/lib/connect/types.ts';

let counter = 0;
const id = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

function contact(
	firstName: string,
	lastName: string,
	extra: Partial<ContactData> = {},
	addedOn = '2026-01-01'
) {
	return createContact(
		'user-a',
		{ ...emptyContactData(), firstName, lastName, ...extra },
		{ now: () => `${addedOn}T12:00:00.000Z`, newId: id }
	);
}

function meetup(
	contacts: StoredContact[],
	date: string,
	extra: Partial<StoredInteraction['data']> = {}
) {
	return createInteraction(
		'user-a',
		{
			type: 'meetup',
			contactIds: contacts.map((item) => item.id),
			date,
			channel: null,
			place: '',
			note: '',
			...extra
		},
		{ now: () => `${date}T20:00:00.000Z`, newId: id }
	);
}

function checkIn(person: StoredContact, date: string, channel = 'whatsapp') {
	return createInteraction(
		'user-a',
		{ type: 'checkin', contactIds: [person.id], date, channel, place: '', note: '' },
		{ now: () => `${date}T20:00:00.000Z`, newId: id }
	);
}

test('day helpers count calendar days and ignore daylight saving', () => {
	assert.equal(addDays('2026-03-07', 2), '2026-03-09');
	assert.equal(addDays('2026-12-31', 1), '2027-01-01');
	assert.equal(daysBetween('2026-01-01', '2027-01-01'), 365);
	assert.equal(daysBetween('2026-03-01', '2026-02-27'), -2);
	assert.equal(isDayKey('2026-02-29'), false);
	assert.equal(isDayKey('2028-02-29'), true);
});

test('spans and intervals read like the mockups', () => {
	assert.equal(formatSpan(-18), '18 days');
	assert.equal(formatSpan(60), '2 months');
	assert.equal(formatSpan(400), '1 year');
	assert.equal(formatInterval(30), 'every month');
	assert.equal(formatInterval(90), 'every 3 months');
	assert.equal(formatInterval(182), 'every 6 months');
	assert.equal(formatInterval(365), 'every year');
	assert.equal(formatInterval(14), 'every 2 weeks');
});

test('birthdays without a year come round every year, and Feb 29 falls on Feb 28', () => {
	assert.deepEqual(parseBirthday('03-09'), { year: null, month: 3, day: 9 });
	assert.equal(parseBirthday('02-30'), null);
	assert.equal(nextBirthday('03-09', '2026-12-21'), '2027-03-09');
	assert.equal(nextBirthday('1998-12-28', '2026-12-21'), '2026-12-28');
	assert.equal(nextBirthday('2000-02-29', '2027-01-01'), '2027-02-28');
	assert.equal(nextBirthday('12-21', '2026-12-21'), '2026-12-21');
});

test('names split on the last word and initials use both names', () => {
	assert.deepEqual(splitName('Maya Okafor'), { firstName: 'Maya', lastName: 'Okafor' });
	assert.deepEqual(splitName('  Ana Lucia Silva '), { firstName: 'Ana Lucia', lastName: 'Silva' });
	assert.deepEqual(splitName('Cher'), { firstName: 'Cher', lastName: '' });
	assert.equal(initials({ firstName: 'maya', lastName: 'okafor' }), 'MO');
	assert.equal(initials({ firstName: '', lastName: '' }), '?');
});

test('a new contact is due from the day it was added, with 3-month and 1-year defaults', () => {
	const maya = contact('Maya', 'Okafor', {}, '2026-01-01');
	const status = contactStatus(maya, [], '2026-04-15');
	assert.equal(status.checkIn.intervalDays, 90);
	assert.equal(status.checkIn.dueOn, '2026-04-01');
	assert.equal(status.checkIn.overdue, true);
	assert.equal(status.meetup.dueOn, '2027-01-01');
	assert.equal(status.overdue, true);
	assert.equal(status.nextDueOn, '2026-04-01');
	assert.equal(status.nextDaysLeft, -14);
});

test('a meetup counts as a check-in, but a check-in does not count as a meetup', () => {
	const maya = contact('Maya', 'Okafor', { checkInDays: 30, meetupDays: 365 });
	const records = [maya, checkIn(maya, '2026-11-02'), meetup([maya], '2026-08-14')];
	const status = contactStatus(maya, countedInteractions(records), '2026-12-21');
	assert.equal(status.checkIn.last?.data.date, '2026-11-02');
	assert.equal(status.checkIn.dueOn, '2026-12-02');
	assert.equal(status.checkIn.daysLeft, -19);
	assert.equal(status.meetup.last?.data.date, '2026-08-14');
	assert.equal(status.meetup.dueOn, '2027-08-14');

	const afterMeetup = contactStatus(
		maya,
		countedInteractions([...records, meetup([maya], '2026-12-20')]),
		'2026-12-21'
	);
	assert.equal(afterMeetup.checkIn.dueOn, '2027-01-19');
	assert.equal(afterMeetup.overdue, false);
});

test('goals that are off never make anyone overdue', () => {
	const leo = contact('Leo', 'Brandt', { checkInDays: null, meetupDays: null }, '2020-01-01');
	const status = contactStatus(leo, [], '2026-12-21');
	assert.equal(status.overdue, false);
	assert.equal(status.nextDueOn, null);
});

test('pending, dismissed and deleted interactions do not count', () => {
	const maya = contact('Maya', 'Okafor', { checkInDays: 30 }, '2026-01-01');
	const pending = createInteraction('user-a', {
		type: 'checkin',
		contactIds: [maya.id],
		date: '2026-12-20',
		channel: 'whatsapp',
		place: '',
		note: 'Talked about her new job',
		source: 'auto',
		status: 'pending'
	});
	const deleted = { ...checkIn(maya, '2026-12-19'), deletedAt: '2026-12-20T00:00:00.000Z' };
	const [status] = contactStatuses([maya, pending, deleted], '2026-12-21');
	assert.equal(status!.checkIn.last, null);
	assert.equal(status!.overdue, true);
});

test('snoozing hides the overdue marker until the snooze ends', () => {
	const maya = contact('Maya', 'Okafor', { checkInDays: 30 }, '2026-01-01');
	const snoozed = snoozeContact(maya, '2026-12-21');
	assert.equal(snoozed.data.snoozedUntil, '2026-12-28');
	assert.equal(contactStatus(snoozed, [], '2026-12-21').overdue, false);
	assert.equal(contactStatus(snoozed, [], '2026-12-21').snoozed, true);
	assert.equal(contactStatus(snoozed, [], '2026-12-28').overdue, true);
});

test('A–Z groups by last name in letter sections, folds accents and puts the rest under #', () => {
	const people = [
		contact('Kenji', 'Watanabe'),
		contact('Amara', 'Diallo'),
		contact('Émile', 'Ébert'),
		contact('Leo', 'Brandt'),
		contact('Cher', ''),
		contact('7', ''),
		contact('Daniel', 'Reyes'),
		contact('Ana', 'Diaz')
	];
	const sections = alphabeticalSections(contactStatuses(people, '2026-02-01'));
	assert.deepEqual(
		sections.map((section) => section.label),
		['B', 'C', 'D', 'E', 'R', 'W', '#']
	);
	assert.deepEqual(
		sections
			.find((section) => section.label === 'D')!
			.items.map((item) => item.contact.data.firstName),
		['Amara', 'Ana']
	);
	assert.equal(sectionLetter({ ...emptyContactData(), firstName: 'Cher' }), 'C');
});

test('Next up lists overdue people first, most overdue on top, then by soonest due', () => {
	const maya = contact('Maya', 'Okafor', { checkInDays: 30 }, '2026-01-01');
	const priya = contact('Priya', 'Raman', { checkInDays: 90 }, '2026-01-01');
	const hana = contact('Hana', 'Kim', { checkInDays: 30 }, '2026-01-01');
	const off = contact('Off', 'Person', { checkInDays: null, meetupDays: null });
	const records = [
		maya,
		priya,
		hana,
		off,
		checkIn(maya, '2026-11-02'),
		checkIn(priya, '2026-07-22'),
		checkIn(hana, '2026-12-10')
	];
	const sections = nextUpSections(contactStatuses(records, '2026-12-21'));
	assert.deepEqual(
		sections.map((section) => [
			section.label,
			section.items.map((item) => item.contact.data.firstName)
		]),
		[
			['Overdue', ['Priya', 'Maya']],
			['Coming up', ['Hana']],
			['Later', ['Off']]
		]
	);
});

test('companions come from who was at meetups together, with no saved groups', () => {
	const daniel = contact('Daniel', 'Reyes');
	const priya = contact('Priya', 'Raman');
	const jonah = contact('Jonah', 'Feld');
	const maya = contact('Maya', 'Okafor');
	const pranav = contact('Pranav', 'Shah');
	const all = [daniel, priya, jonah, maya, pranav];
	const interactions = countedInteractions([
		meetup([daniel, priya], '2026-01-01'),
		meetup([daniel, priya, jonah], '2026-02-01'),
		meetup([daniel, priya], '2026-03-01'),
		meetup([daniel, maya], '2026-04-01'),
		checkIn(daniel, '2026-05-01')
	]);

	const suggested = suggestCompanions(all, interactions, [daniel.id]);
	assert.deepEqual(
		suggested.map((entry) => [entry.contact.data.firstName, entry.score]),
		[
			['Priya', 3],
			['Jonah', 1],
			['Maya', 1]
		]
	);
	assert.deepEqual(suggestCompanions(all, interactions, []), []);

	const typed = searchCompanions(all, interactions, [daniel.id], 'pr');
	assert.deepEqual(
		typed.map((entry) => entry.contact.data.firstName),
		['Priya', 'Pranav']
	);
	assert.deepEqual(searchCompanions(all, interactions, [], ''), []);
});

test('search matches the start of any name word or the city, ignoring accents', () => {
	const tomas = contact('Tomás', 'Silva', { city: 'São Paulo' });
	assert.equal(matchesQuery(tomas, 'tom'), true);
	assert.equal(matchesQuery(tomas, 'TOMAS'), true);
	assert.equal(matchesQuery(tomas, 'sil'), true);
	assert.equal(matchesQuery(tomas, 'sao'), true);
	assert.equal(matchesQuery(tomas, 'paulo'), true);
	assert.equal(matchesQuery(tomas, 'mas'), false);
	assert.equal(matchesQuery(tomas, 'tomás sil'), true);
});

test('search can look in names, cities or companies only', () => {
	const maya = contact('Maya', 'Okafor', { city: 'Lisbon, Portugal', company: 'Studio Norte' });
	assert.equal(matchesQuery(maya, 'studio'), true);
	assert.equal(matchesQuery(maya, 'norte'), true);
	assert.equal(matchesQuery(maya, 'studio', 'name'), false);
	assert.equal(matchesQuery(maya, 'studio', 'company'), true);
	assert.equal(matchesQuery(maya, 'lis', 'city'), true);
	assert.equal(matchesQuery(maya, 'lis', 'company'), false);
	assert.equal(matchesQuery(maya, 'oka', 'name'), true);
	assert.equal(matchesQuery(maya, 'portugal', 'city'), true);
	// Contacts saved before companies existed still match by name.
	const older = contact('Leo', 'Brandt', { company: undefined });
	assert.equal(matchesQuery(older, 'leo'), true);
	assert.equal(matchesQuery(older, 'halden', 'company'), false);
});

test('matching cities and companies come with how many people each has', () => {
	const people = [
		contact('Ravi', 'Mehta', { city: 'London, UK', company: 'Longbow' }),
		contact('Arjun', 'Patel', { city: 'London, UK', company: 'Northwind' }),
		contact('Lonnie', 'Shaw', { city: 'Toronto, Canada', company: 'Mapleworks' }),
		contact('Chloe', 'Martin', { city: 'london, uk', company: 'Northwind' })
	];
	assert.deepEqual(matchingGroups(people, 'city', 'lon'), [{ name: 'London, UK', count: 3 }]);
	assert.deepEqual(matchingGroups(people, 'company', 'n'), [{ name: 'Northwind', count: 2 }]);
	assert.deepEqual(matchingGroups(people, 'city', ''), []);
});

test('distance sort groups people by city, nearest first, unknown places last', () => {
	const here = { lat: 43.7, lon: -79.42 };
	const daniel = contact('Daniel', 'Reyes', {
		city: 'Toronto',
		location: { lat: 43.7, lon: -79.4 }
	});
	const ravi = contact('Ravi', 'Mehta', { city: 'London', location: { lat: 51.5, lon: -0.12 } });
	const jonah = contact('Jonah', 'Feld', {
		city: 'New York',
		location: { lat: 40.75, lon: -73.98 }
	});
	const nobody = contact('An', 'Nguyen');
	const sections = distanceSections(
		contactStatuses([ravi, nobody, daniel, jonah], '2026-12-21'),
		here,
		(item) => item.data.location ?? null
	);
	assert.deepEqual(
		sections.map((section) => [section.label, section.items.map((s) => s.contact.data.firstName)]),
		[
			['Toronto · near you', ['Daniel']],
			['New York · 550 km', ['Jonah']],
			['London · 5,700 km', ['Ravi']],
			['No city', ['An']]
		]
	);
});

test('the usual channel comes first, and old sort names still load', () => {
	const data = {
		channels: [
			{ id: 'a', type: 'email' as const, value: 'maya@example.com' },
			{ id: 'b', type: 'whatsapp' as const, value: '+351 912 000 000' }
		],
		pinnedChannelId: 'b'
	};
	assert.deepEqual(
		orderedChannels(data).map((channel) => channel.id),
		['b', 'a']
	);
	assert.equal(parseContactSort('next'), 'due');
	assert.equal(parseContactSort('distance'), 'distance');
	assert.equal(parseContactSort(null), 'az');
	assert.equal(parseContactSort('bogus'), 'az');
});

test('coming up lists birthdays and goals due soon, soonest first', () => {
	const hana = contact('Hana', 'Kim', { birthday: '12-28', checkInDays: null, meetupDays: null });
	const tomas = contact('Tomás', 'Silva', { checkInDays: 30, meetupDays: null }, '2026-12-05');
	const items = upcomingItems(contactStatuses([hana, tomas], '2026-12-21'), '2026-12-21', 30);
	assert.deepEqual(
		items.map((item) => [item.contact.data.firstName, item.kind, item.on]),
		[
			['Hana', 'birthday', '2026-12-28'],
			['Tomás', 'checkin', '2027-01-04']
		]
	);
});

test('saving a contact trims fields, drops empty channels and keeps the pin valid', () => {
	const cleaned = cleanContactData({
		...emptyContactData(),
		firstName: '  Maya ',
		lastName: ' Okafor',
		channels: [
			{ id: 'a', type: 'instagram', value: '  ' },
			{ id: 'b', type: 'whatsapp', value: ' +351 912 000 000 ' }
		],
		pinnedChannelId: 'a'
	});
	assert.equal(cleaned.firstName, 'Maya');
	assert.deepEqual(cleaned.channels, [{ id: 'b', type: 'whatsapp', value: '+351 912 000 000' }]);
	assert.equal(cleaned.pinnedChannelId, 'b');
});

test('deleting a contact removes them from shared meetups and deletes meetups only with them', () => {
	const daniel = contact('Daniel', 'Reyes');
	const priya = contact('Priya', 'Raman');
	const shared = meetup([daniel, priya], '2026-03-01');
	const alone = checkIn(daniel, '2026-04-01');
	const other = checkIn(priya, '2026-05-01');
	const changed = deleteContactWithInteractions(daniel, [shared, alone, other], {
		now: () => '2026-12-21T00:00:00.000Z'
	});
	assert.equal(changed.length, 3);
	const [deletedContact, updatedShared, deletedAlone] = changed;
	assert.equal(deletedContact!.deletedAt, '2026-12-21T00:00:00.000Z');
	assert.deepEqual((updatedShared as StoredInteraction).data.contactIds, [priya.id]);
	assert.equal(updatedShared!.deletedAt, null);
	assert.equal(deletedAlone!.deletedAt, '2026-12-21T00:00:00.000Z');
});
