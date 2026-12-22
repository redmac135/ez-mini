/**
 * ez-connect stores two kinds of record, both synced through the same `connect.records` table:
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
	'linkedin',
	'website',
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

/** A point on the map, in degrees. */
export type LatLon = { lat: number; lon: number };

export type ContactData = {
	firstName: string;
	lastName: string;
	/** Where they work. Added in round 3, so older records may not have it. */
	company?: string;
	/** A line on how you met, such as "HBA, 2024. Intro from Daniel." */
	howWeMet?: string;
	/** Short labels such as "hba" or "close friends". Added in round 5. */
	tags?: string[];
	/** In the order the person set; the first one is the usual way to reach them. */
	channels: Channel[];
	/** The usual way to reach them; an id from `channels`. Kept equal to the first channel. */
	pinnedChannelId: string | null;
	/** Days between check-ins, or null when off. */
	checkInDays: number | null;
	/** Days between meetups, or null when off. */
	meetupDays: number | null;
	/** `MM-DD` or `YYYY-MM-DD`. */
	birthday: string | null;
	city: string;
	/** Where `city` is, when it was picked from the city list; null for a typed city. */
	location?: LatLon | null;
	/** IANA time zone, such as `Europe/Lisbon`. */
	timeZone: string | null;
	notes: string;
	/** Hides the overdue marker until this date (`YYYY-MM-DD`). */
	snoozedUntil: string | null;
	/**
	 * You see them often anyway, such as a flatmate or a colleague: the goals stay set but never
	 * come due. Added in round 6.
	 */
	meetsRegularly?: boolean;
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

/** The quick choices for each goal. Anything else is "Other: every N weeks, months or years". */
export const CHECK_IN_PRESETS: Array<{ label: string; days: number }> = [
	{ label: '1 week', days: 7 },
	{ label: '1 month', days: 30 },
	{ label: '3 months', days: 90 },
	{ label: '6 months', days: 182 }
];

export const MEETUP_PRESETS: Array<{ label: string; days: number }> = [
	{ label: '6 months', days: 182 },
	{ label: '1 year', days: 365 },
	{ label: '2 years', days: 730 }
];

export function emptyContactData(): ContactData {
	return {
		firstName: '',
		lastName: '',
		company: '',
		howWeMet: '',
		tags: [],
		channels: [],
		pinnedChannelId: null,
		checkInDays: DEFAULT_CHECK_IN_DAYS,
		meetupDays: DEFAULT_MEETUP_DAYS,
		birthday: null,
		city: '',
		location: null,
		timeZone: null,
		notes: '',
		snoozedUntil: null,
		meetsRegularly: false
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

/** What the check-in screen hands back: one or more contacts, how, when and a note. */
export type CheckInDraft = {
	contactIds: string[];
	/** A channel type, or "call", "video call", "in person". */
	channel: string;
	date: string;
	note: string;
};
