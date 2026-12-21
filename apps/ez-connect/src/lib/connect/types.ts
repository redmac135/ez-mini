/**
 * Easy Connect stores two kinds of record, both synced through the same `connect.records` table:
 *
 * - a **contact**: a person, the ways to reach them and how often to keep in touch;
 * - an **interaction**: a check-in or a meetup with one or more contacts.
 *
 * A meetup also counts as a check-in for everyone in it. Interactions logged by hand are
 * `source: 'manual'` and `status: 'confirmed'`. A later message-tracking service can add
 * `source: 'auto'` interactions with `status: 'pending'`, which count only once confirmed.
 */

export const ANONYMOUS_USER_ID = 'anonymous';

export const CHANNEL_TYPES = [
	'whatsapp',
	'instagram',
	'discord',
	'phone',
	'email',
	'imessage',
	'telegram',
	'other'
] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export type Channel = {
	id: string;
	type: ChannelType;
	/** A handle, number, address or link, as the person typed it. */
	value: string;
	/** Free label for `other`, such as "LinkedIn". */
	label?: string;
};

export type ContactData = {
	firstName: string;
	lastName: string;
	channels: Channel[];
	/** The usual way to reach them; an id from `channels`. */
	pinnedChannelId: string | null;
	/** Days between check-ins, or null when off. */
	checkInDays: number | null;
	/** Days between meetups, or null when off. */
	meetupDays: number | null;
	/** `MM-DD` or `YYYY-MM-DD`. */
	birthday: string | null;
	city: string;
	/** IANA time zone, such as `Europe/Lisbon`. */
	timeZone: string | null;
	notes: string;
	/** Hides the overdue marker until this date (`YYYY-MM-DD`). */
	snoozedUntil: string | null;
};

export type InteractionType = 'checkin' | 'meetup';
export type InteractionSource = 'manual' | 'auto';
export type InteractionStatus = 'confirmed' | 'pending' | 'dismissed';

export type InteractionData = {
	type: InteractionType;
	contactIds: string[];
	/** Local calendar day, `YYYY-MM-DD`. */
	date: string;
	/** Channel type for a check-in, such as `whatsapp`, or `call` / `in person`. */
	channel: string | null;
	/** Where a meetup happened. */
	place: string;
	/** One line on what you talked about or did. */
	note: string;
	source: InteractionSource;
	status: InteractionStatus;
};

type RecordBase = {
	id: string;
	userId: string;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	lastSyncedAt: string | null;
	lastRemoteChangeAt?: string | null;
};

export type StoredContact = RecordBase & { kind: 'contact'; data: ContactData };
export type StoredInteraction = RecordBase & { kind: 'interaction'; data: InteractionData };
export type StoredConnectRecord = StoredContact | StoredInteraction;

export type RecordKind = StoredConnectRecord['kind'];

/** Defaults for a new contact: check in every 3 months, meet up once a year. */
export const DEFAULT_CHECK_IN_DAYS = 90;
export const DEFAULT_MEETUP_DAYS = 365;

export const CHECK_IN_OPTIONS: Array<{ label: string; days: number | null }> = [
	{ label: '2 weeks', days: 14 },
	{ label: '1 month', days: 30 },
	{ label: '3 months', days: 90 },
	{ label: '6 months', days: 182 },
	{ label: 'Off', days: null }
];

export const MEETUP_OPTIONS: Array<{ label: string; days: number | null }> = [
	{ label: '3 months', days: 90 },
	{ label: '6 months', days: 182 },
	{ label: '1 year', days: 365 },
	{ label: 'Off', days: null }
];

export function emptyContactData(): ContactData {
	return {
		firstName: '',
		lastName: '',
		channels: [],
		pinnedChannelId: null,
		checkInDays: DEFAULT_CHECK_IN_DAYS,
		meetupDays: DEFAULT_MEETUP_DAYS,
		birthday: null,
		city: '',
		timeZone: null,
		notes: '',
		snoozedUntil: null
	};
}

/** What the meetup screen hands back: chosen contacts plus names typed that are not contacts yet. */
export type MeetupDraft = {
	contactIds: string[];
	newPeople: Array<{ firstName: string; lastName: string }>;
	date: string;
	place: string;
	note: string;
};
