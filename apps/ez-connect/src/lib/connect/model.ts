import { addDays, dayKeyOfTimestamp, daysBetween, nextBirthday, type DayKey } from './dates.ts';
import { distanceKm, fold, formatDistance } from './places.ts';
import type {
	Channel,
	ContactData,
	LatLon,
	StoredConnectRecord,
	StoredContact,
	StoredInteraction
} from './types.ts';

export type GoalState = {
	/** Days between touches, or null when this goal is off. */
	intervalDays: number | null;
	/** The latest interaction that counts for this goal. */
	last: StoredInteraction | null;
	/** When the next one is due, or null when the goal is off. */
	dueOn: DayKey | null;
	/** Days until due; negative when overdue. */
	daysLeft: number | null;
	overdue: boolean;
};

export type ContactStatus = {
	contact: StoredContact;
	checkIn: GoalState;
	meetup: GoalState;
	/** Overdue on either goal and not snoozed. */
	overdue: boolean;
	snoozed: boolean;
	/** The soonest due date across both goals. */
	nextDueOn: DayKey | null;
	/** Days until `nextDueOn`; negative when overdue. */
	nextDaysLeft: number | null;
	birthdayOn: DayKey | null;
};

export function displayName(data: Pick<ContactData, 'firstName' | 'lastName'>) {
	return [data.firstName.trim(), data.lastName.trim()].filter(Boolean).join(' ') || 'No name';
}

export function initials(data: Pick<ContactData, 'firstName' | 'lastName'>) {
	const letters = [data.firstName, data.lastName]
		.map((part) => Array.from(part.trim())[0] ?? '')
		.join('');
	return letters.toUpperCase() || '?';
}

/** Splits a typed full name: the last word is the last name, as Apple Contacts does. */
export function splitName(fullName: string) {
	const words = fullName.trim().split(/\s+/).filter(Boolean);
	if (words.length <= 1) return { firstName: words[0] ?? '', lastName: '' };
	return { firstName: words.slice(0, -1).join(' '), lastName: words.at(-1)! };
}

export function liveContacts(records: StoredConnectRecord[]) {
	return records.filter(
		(record): record is StoredContact => record.kind === 'contact' && !record.deletedAt
	);
}

/** Interactions that count: not deleted, and confirmed (auto-detected ones count once confirmed). */
export function countedInteractions(records: StoredConnectRecord[]) {
	return records.filter(
		(record): record is StoredInteraction =>
			record.kind === 'interaction' && !record.deletedAt && record.data.status === 'confirmed'
	);
}

/** Newest first, by day and then by when it was logged. */
export function compareInteractionsNewestFirst(a: StoredInteraction, b: StoredInteraction) {
	return (
		b.data.date.localeCompare(a.data.date) ||
		b.createdAt.localeCompare(a.createdAt) ||
		b.id.localeCompare(a.id)
	);
}

export function interactionsFor(contactId: string, interactions: StoredInteraction[]) {
	return interactions
		.filter((interaction) => interaction.data.contactIds.includes(contactId))
		.sort(compareInteractionsNewestFirst);
}

function goal(
	intervalDays: number | null,
	last: StoredInteraction | null,
	since: DayKey,
	today: DayKey,
	regular = false
): GoalState {
	if (!intervalDays) {
		return { intervalDays: null, last, dueOn: null, daysLeft: null, overdue: false };
	}
	// Someone you meet regularly keeps their goals, but they never come due.
	if (regular) return { intervalDays, last, dueOn: null, daysLeft: null, overdue: false };
	const dueOn = addDays(last?.data.date ?? since, intervalDays);
	const daysLeft = daysBetween(today, dueOn);
	return { intervalDays, last, dueOn, daysLeft, overdue: daysLeft < 0 };
}

/**
 * Where a contact stands. Any counted interaction is a check-in, and a meetup also counts as one.
 * With nothing logged yet, the goals run from the day the contact was added. Someone you meet
 * regularly is never due.
 */
export function contactStatus(
	contact: StoredContact,
	interactions: StoredInteraction[],
	today: DayKey
): ContactStatus {
	const own = interactionsFor(contact.id, interactions);
	const lastAny = own[0] ?? null;
	const lastMeetup = own.find((interaction) => interaction.data.type === 'meetup') ?? null;
	const since = dayKeyOfTimestamp(contact.createdAt);
	const regular = Boolean(contact.data.meetsRegularly);
	const checkIn = goal(contact.data.checkInDays, lastAny, since, today, regular);
	const meetup = goal(contact.data.meetupDays, lastMeetup, since, today, regular);
	const snoozed = Boolean(contact.data.snoozedUntil && contact.data.snoozedUntil > today);
	const dueDates = [checkIn.dueOn, meetup.dueOn].filter((day): day is DayKey => day !== null);
	const nextDueOn = dueDates.length ? dueDates.sort()[0]! : null;
	return {
		contact,
		checkIn,
		meetup,
		snoozed,
		overdue: !snoozed && (checkIn.overdue || meetup.overdue),
		nextDueOn,
		nextDaysLeft: nextDueOn ? daysBetween(today, nextDueOn) : null,
		birthdayOn: nextBirthday(contact.data.birthday, today)
	};
}

export function contactStatuses(records: StoredConnectRecord[], today: DayKey) {
	const interactions = countedInteractions(records);
	return liveContacts(records).map((contact) => contactStatus(contact, interactions, today));
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** The key a contact sorts and groups by: last name, or first name when there is none. */
function sortName(data: ContactData) {
	return (data.lastName.trim() || data.firstName.trim()).normalize('NFKD');
}

export function compareByLastName(a: StoredContact, b: StoredContact) {
	return (
		collator.compare(sortName(a.data), sortName(b.data)) ||
		collator.compare(a.data.firstName, b.data.firstName) ||
		a.id.localeCompare(b.id)
	);
}

/** The section letter: A–Z, or `#` for anything else. Accents fold into their letter. */
export function sectionLetter(data: ContactData) {
	const first = sortName(data)
		.replace(/[\u0300-\u036f]/g, '')
		.charAt(0)
		.toUpperCase();
	return /^[A-Z]$/.test(first) ? first : '#';
}

/** The orders of the contact list: A–Z by last name, by when they're due, or by distance. */
export type ContactSort = 'az' | 'due' | 'distance';

export const CONTACT_SORTS: Array<{ id: ContactSort; label: string }> = [
	{ id: 'due', label: 'Due date' },
	{ id: 'distance', label: 'Distance from you' },
	{ id: 'az', label: 'A–Z, last name' }
];

/** Reads a saved sort; the old "Next up" is now "Due date". */
export function parseContactSort(value: string | null): ContactSort {
	if (value === 'next') return 'due';
	return value === 'due' || value === 'distance' || value === 'az' ? value : 'az';
}

export type ContactSection = { label: string; items: ContactStatus[] };

/** A–Z by last name, in letter sections like Apple Contacts. `#` comes last. */
export function alphabeticalSections(statuses: ContactStatus[]): ContactSection[] {
	const sorted = [...statuses].sort((a, b) => compareByLastName(a.contact, b.contact));
	const sections = new Map<string, ContactStatus[]>();
	for (const status of sorted) {
		const letter = sectionLetter(status.contact.data);
		sections.set(letter, [...(sections.get(letter) ?? []), status]);
	}
	return [...sections.entries()]
		.sort(([a], [b]) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)))
		.map(([label, items]) => ({ label, items }));
}

/**
 * Who to talk to next: overdue first (most overdue on top), then by soonest due.
 * Snoozed people and people with every goal off come last, alphabetically.
 */
export function nextUpSections(statuses: ContactStatus[]): ContactSection[] {
	const byDue = (a: ContactStatus, b: ContactStatus) =>
		(a.nextDaysLeft ?? 0) - (b.nextDaysLeft ?? 0) || compareByLastName(a.contact, b.contact);
	const overdue = statuses.filter((status) => status.overdue).sort(byDue);
	const upcoming = statuses
		.filter((status) => !status.overdue && !status.snoozed && status.nextDueOn)
		.sort(byDue);
	const rest = statuses
		.filter((status) => !status.overdue && (status.snoozed || !status.nextDueOn))
		.sort((a, b) => compareByLastName(a.contact, b.contact));
	return [
		{ label: 'Overdue', items: overdue },
		{ label: 'Coming up', items: upcoming },
		{ label: 'Later', items: rest }
	].filter((section) => section.items.length > 0);
}

/** How many meetups each pair of contacts shared, keyed `a|b` with ids sorted. */
export function meetupPairCounts(interactions: StoredInteraction[]) {
	const counts = new Map<string, number>();
	for (const interaction of interactions) {
		if (interaction.data.type !== 'meetup') continue;
		const ids = [...new Set(interaction.data.contactIds)].sort();
		for (let i = 0; i < ids.length; i += 1) {
			for (let j = i + 1; j < ids.length; j += 1) {
				const key = `${ids[i]}|${ids[j]}`;
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
		}
	}
	return counts;
}

export function togetherCount(pairs: Map<string, number>, a: string, b: string) {
	return pairs.get([a, b].sort().join('|')) ?? 0;
}

/** How often `candidate` was at a meetup with anyone already chosen. */
export function companionScore(pairs: Map<string, number>, candidate: string, chosen: string[]) {
	return chosen.reduce((total, id) => total + togetherCount(pairs, candidate, id), 0);
}

/** People usually seen with those already chosen, best first. No saved groups needed. */
export function suggestCompanions(
	contacts: StoredContact[],
	interactions: StoredInteraction[],
	chosen: string[],
	limit = 3
) {
	const pairs = meetupPairCounts(interactions);
	return contacts
		.filter((contact) => !chosen.includes(contact.id))
		.map((contact) => ({ contact, score: companionScore(pairs, contact.id, chosen) }))
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score || compareByLastName(a.contact, b.contact))
		.slice(0, limit);
}

function normalizeForSearch(value: string) {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase();
}

/** True when any word of `value`, or the whole of it, starts with the query. */
function startsAnyWord(value: string, needle: string) {
	const folded = normalizeForSearch(value);
	return (
		folded.startsWith(needle) || folded.split(/[\s,.()-]+/).some((word) => word.startsWith(needle))
	);
}

/** Where a search looks: everywhere, or only names, cities or companies. */
export type SearchField = 'all' | 'name' | 'city' | 'company';

/** Matches a word of the name, city or company (or only the field asked for) that starts with the query. */
export function matchesQuery(contact: StoredContact, query: string, field: SearchField = 'all') {
	const needle = normalizeForSearch(query.trim());
	if (!needle) return true;
	const { data } = contact;
	if (field === 'all' || field === 'name') {
		if (startsAnyWord(data.firstName, needle) || startsAnyWord(data.lastName, needle)) return true;
		if (normalizeForSearch(displayName(data)).startsWith(needle)) return true;
	}
	if ((field === 'all' || field === 'city') && startsAnyWord(data.city, needle)) return true;
	if ((field === 'all' || field === 'company') && startsAnyWord(data.company ?? '', needle))
		return true;
	return false;
}

export type SearchGroup = { name: string; count: number };

/** Cities or companies that match the query, with how many contacts each has, most first. */
export function matchingGroups(
	contacts: StoredContact[],
	key: 'city' | 'company',
	query: string
): SearchGroup[] {
	const needle = normalizeForSearch(query.trim());
	if (!needle) return [];
	const counts = new Map<string, { name: string; count: number }>();
	for (const contact of contacts) {
		const name = (contact.data[key] ?? '').trim();
		if (!name || !startsAnyWord(name, needle)) continue;
		const id = fold(name);
		const entry = counts.get(id) ?? { name, count: 0 };
		entry.count += 1;
		counts.set(id, entry);
	}
	return [...counts.values()].sort((a, b) => b.count - a.count || collator.compare(a.name, b.name));
}

/** Same city or company, ignoring case and accents. */
export function sameName(a: string | undefined, b: string) {
	return fold(a ?? '') === fold(b);
}

/** Name autocomplete for logging a meetup: matching names, people seen with the chosen ranked up. */
export function searchCompanions(
	contacts: StoredContact[],
	interactions: StoredInteraction[],
	chosen: string[],
	query: string,
	limit = 5
) {
	if (!query.trim()) return [];
	const pairs = meetupPairCounts(interactions);
	return contacts
		.filter((contact) => !chosen.includes(contact.id) && matchesQuery(contact, query))
		.map((contact) => ({ contact, score: companionScore(pairs, contact.id, chosen) }))
		.sort((a, b) => b.score - a.score || compareByLastName(a.contact, b.contact))
		.slice(0, limit);
}

export type UpcomingItem = {
	contact: StoredContact;
	kind: 'birthday' | 'checkin' | 'meetup';
	on: DayKey;
};

/** Birthdays and goals coming up within `withinDays`, soonest first. */
export function upcomingItems(statuses: ContactStatus[], today: DayKey, withinDays = 30) {
	const until = addDays(today, withinDays);
	const items: UpcomingItem[] = [];
	for (const status of statuses) {
		const { contact } = status;
		if (status.birthdayOn && status.birthdayOn <= until) {
			items.push({ contact, kind: 'birthday', on: status.birthdayOn });
		}
		if (status.snoozed) continue;
		for (const [kind, state] of [
			['checkin', status.checkIn],
			['meetup', status.meetup]
		] as const) {
			if (state.dueOn && !state.overdue && state.dueOn <= until) {
				items.push({ contact, kind, on: state.dueOn });
			}
		}
	}
	return items.sort((a, b) => a.on.localeCompare(b.on) || compareByLastName(a.contact, b.contact));
}

/** The contact's channels with the usual one first, for older records saved with a pin. */
export function orderedChannels(
	data: Pick<ContactData, 'channels' | 'pinnedChannelId'>
): Channel[] {
	const pinned = data.channels.find((channel) => channel.id === data.pinnedChannelId);
	return pinned
		? [pinned, ...data.channels.filter((channel) => channel !== pinned)]
		: data.channels;
}

/**
 * Grouped by city, nearest first, with how far each city is ("Toronto · near you").
 * `locate` gives a contact's place; people without one come last under "No city".
 */
export function distanceSections(
	statuses: ContactStatus[],
	here: LatLon,
	locate: (contact: StoredContact) => LatLon | null
): ContactSection[] {
	const groups = new Map<string, { label: string; km: number; items: ContactStatus[] }>();
	const unknown: ContactStatus[] = [];
	for (const status of statuses) {
		const where = locate(status.contact);
		if (!where) {
			unknown.push(status);
			continue;
		}
		const city = status.contact.data.city.trim() || 'Unnamed place';
		const key = fold(city);
		const group = groups.get(key) ?? { label: city, km: distanceKm(here, where), items: [] };
		group.items.push(status);
		groups.set(key, group);
	}
	const byName = (a: ContactStatus, b: ContactStatus) => compareByLastName(a.contact, b.contact);
	const sections = [...groups.values()]
		.sort((a, b) => a.km - b.km || collator.compare(a.label, b.label))
		.map((group) => ({
			label: `${group.label} · ${formatDistance(group.km)}`,
			items: group.items.sort(byName)
		}));
	if (unknown.length) sections.push({ label: 'No city', items: unknown.sort(byName) });
	return sections;
}

/**
 * Each contact's place: saved with the city when it was picked from the list, else looked up
 * from the typed city name once the city list has loaded (`lookup` is null until then).
 */
export function contactLocations(
	contacts: StoredContact[],
	lookup: ((city: string) => LatLon | null) | null
) {
	const locations = new Map<string, LatLon | null>();
	for (const contact of contacts) {
		const saved = contact.data.location;
		const city = contact.data.city.trim();
		locations.set(contact.id, saved ?? (lookup && city ? lookup(city) : null));
	}
	return locations;
}

export type CityGroup = {
	/** The folded city name, so "london, uk" and "London, UK" are one city. */
	key: string;
	name: string;
	where: LatLon;
	people: ContactStatus[];
	overdue: boolean;
};

/** People grouped by city for the map, and those with no known place. */
export function groupByCity(
	statuses: ContactStatus[],
	locate: (contact: StoredContact) => LatLon | null
) {
	const groups = new Map<string, CityGroup>();
	const nowhere: ContactStatus[] = [];
	for (const status of statuses) {
		const where = locate(status.contact);
		if (!where) {
			nowhere.push(status);
			continue;
		}
		const name = status.contact.data.city.trim() || 'Unnamed place';
		const key = fold(name);
		const group = groups.get(key) ?? { key, name, where, people: [], overdue: false };
		group.people.push(status);
		group.overdue ||= status.overdue;
		groups.set(key, group);
	}
	return { groups: [...groups.values()], nowhere };
}
