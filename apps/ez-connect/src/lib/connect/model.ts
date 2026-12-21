import { addDays, dayKeyOfTimestamp, daysBetween, nextBirthday, type DayKey } from './dates.ts';
import type {
	ContactData,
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
	today: DayKey
): GoalState {
	if (!intervalDays) {
		return { intervalDays: null, last, dueOn: null, daysLeft: null, overdue: false };
	}
	const dueOn = addDays(last?.data.date ?? since, intervalDays);
	const daysLeft = daysBetween(today, dueOn);
	return { intervalDays, last, dueOn, daysLeft, overdue: daysLeft < 0 };
}

/**
 * Where a contact stands. Any counted interaction is a check-in, and a meetup also counts as one.
 * With nothing logged yet, the goals run from the day the contact was added.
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
	const checkIn = goal(contact.data.checkInDays, lastAny, since, today);
	const meetup = goal(contact.data.meetupDays, lastMeetup, since, today);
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

/** The two orders of the contact list. */
export type ContactSort = 'az' | 'next';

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
		{ label: 'Next', items: upcoming },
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

/** Matches any word of the name (or the city) that starts with the query. */
export function matchesQuery(contact: StoredContact, query: string) {
	const needle = normalizeForSearch(query.trim());
	if (!needle) return true;
	const haystack = normalizeForSearch(
		`${contact.data.firstName} ${contact.data.lastName} ${contact.data.city}`
	);
	if (haystack.split(/\s+/).some((word) => word.startsWith(needle))) return true;
	return normalizeForSearch(displayName(contact.data)).startsWith(needle);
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
