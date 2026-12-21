import { addDays, localDate } from './dates.ts';
import { DEFAULT_DETECT_OPTIONS, detectConversations, type Conversation } from './detect.ts';
import type { DetectOptions } from './detect.ts';
import { buildContactIndex, matchIdentity, type MatchedBy } from './match.ts';
import { SOURCE_LABELS } from './types.ts';
import type {
	ContactLike,
	Identity,
	PendingCheckInPayload,
	RemoteRecord,
	Source,
	Thread
} from './types.ts';
import { uuidV5 } from './uuid.ts';

export type TrackOptions = DetectOptions & {
	defaultCountryCode: string;
	/** "Now", for tests. */
	now: Date;
	/**
	 * Conversations from this day on are all proposed. Older ones are only used for each
	 * person's latest chat, so a first import sets "last talked" without a flood of cards.
	 * Defaults to 30 days before `now`.
	 */
	since?: string;
	/** Use an email's subject line as the note (off: the note only counts messages). */
	emailSubjects: boolean;
};

export const DEFAULT_TRACK_OPTIONS: Omit<TrackOptions, 'now'> = {
	...DEFAULT_DETECT_OPTIONS,
	defaultCountryCode: '1',
	emailSubjects: false
};

export type Unmatched = {
	source: Source;
	/** Who the chat seems to be with, as the source names them, to add as a contact. */
	who: string;
	reason: 'unknown' | 'ambiguous';
	conversations: number;
	lastDate: string;
};

export type Skipped = {
	contactId: string;
	date: string;
	reason: 'already-proposed' | 'already-logged' | 'older-than-latest';
};

export type TrackResult = {
	records: PendingCheckInPayload[];
	unmatched: Unmatched[];
	skipped: Skipped[];
	/** How each proposal's person was found, for the report. */
	matchedBy: Record<string, MatchedBy>;
};

/** The deterministic id of the pending check-in for one person on one day. */
export function pendingCheckInId(contactId: string, date: string) {
	return uuidV5(`connect-tracker:checkin:${contactId}:${date}`);
}

function describe(identity: Identity) {
	return (
		identity.name ??
		identity.email ??
		(identity.phone ? `+${identity.phone}` : undefined) ??
		(identity.instagram ? `@${identity.instagram}` : undefined) ??
		identity.discordUsername ??
		identity.discordId ??
		'someone'
	);
}

function noteFor(conversations: Conversation[], emailSubjects: boolean) {
	if (emailSubjects) {
		const subject = conversations.find((conversation) => conversation.subject)?.subject;
		if (subject) return subject.length > 120 ? `${subject.slice(0, 119)}…` : subject;
	}
	const bySource = new Map<Source, number>();
	for (const conversation of conversations) {
		bySource.set(
			conversation.source,
			(bySource.get(conversation.source) ?? 0) + conversation.mine + conversation.theirs
		);
	}
	const parts = [...bySource].map(([source, count]) =>
		source === 'email'
			? `${count} email${count === 1 ? '' : 's'}`
			: `${count} message${count === 1 ? '' : 's'} on ${SOURCE_LABELS[source]}`
	);
	const guessed = conversations.every((conversation) => conversation.oneSided);
	return `${parts.join(', ')}${guessed ? ' (only your side seen)' : ''}`;
}

/**
 * Turns chats into pending check-ins: one per person per day, whatever mix of apps it was.
 *
 * Nothing already in connect is touched. A proposal whose id exists is left alone (you may
 * have confirmed or dismissed it, and the API's newest-write-wins sync would undo that), and
 * a day you already logged by hand for that person gets no proposal.
 */
export function track(
	threads: Thread[],
	contacts: ContactLike[],
	existing: RemoteRecord[],
	partial: Partial<TrackOptions> = {}
): TrackResult {
	const options: TrackOptions = { ...DEFAULT_TRACK_OPTIONS, now: new Date(), ...partial };
	const today = localDate(options.now.getTime(), options.timeZone);
	const since = options.since ?? addDays(today, -30);
	const index = buildContactIndex(contacts, options.defaultCountryCode);

	const existingIds = new Set(existing.map((record) => record.id));
	const logged = new Set<string>();
	for (const record of existing) {
		if (record.kind !== 'interaction' || record.deleted_at) continue;
		const data = record.data;
		if (data.status !== undefined && data.status !== 'confirmed') continue;
		if (!Array.isArray(data.contactIds) || typeof data.date !== 'string') continue;
		for (const contactId of data.contactIds) logged.add(`${contactId}|${data.date}`);
	}

	const byDay = new Map<string, { contactId: string; date: string; items: Conversation[] }>();
	const matchedBy: Record<string, MatchedBy> = {};
	const unmatched = new Map<string, Unmatched>();
	for (const thread of threads) {
		const conversations = detectConversations(thread, options).filter(
			(conversation) => conversation.date <= today
		);
		if (!conversations.length) continue;
		const match = matchIdentity(index, thread.counterpart, options.defaultCountryCode);
		if (match.contactId === null) {
			const who = describe(thread.counterpart);
			const key = `${thread.source}|${who}|${match.reason}`;
			const entry = unmatched.get(key) ?? {
				source: thread.source,
				who,
				reason: match.reason,
				conversations: 0,
				lastDate: ''
			};
			entry.conversations += conversations.length;
			for (const conversation of conversations) {
				if (conversation.date > entry.lastDate) entry.lastDate = conversation.date;
			}
			unmatched.set(key, entry);
			continue;
		}
		matchedBy[match.contactId] ??= match.by;
		for (const conversation of conversations) {
			const key = `${match.contactId}|${conversation.date}`;
			const day = byDay.get(key) ?? {
				contactId: match.contactId,
				date: conversation.date,
				items: []
			};
			day.items.push(conversation);
			byDay.set(key, day);
		}
	}

	// Before `since`, only each person's latest day is kept.
	const latestOld = new Map<string, string>();
	for (const day of byDay.values()) {
		if (day.date >= since) continue;
		const current = latestOld.get(day.contactId);
		if (!current || day.date > current) latestOld.set(day.contactId, day.date);
	}

	const stamp = options.now.toISOString();
	const records: PendingCheckInPayload[] = [];
	const skipped: Skipped[] = [];
	const days = [...byDay.values()].sort(
		(a, b) => a.date.localeCompare(b.date) || a.contactId.localeCompare(b.contactId)
	);
	for (const { contactId, date, items } of days) {
		if (date < since && latestOld.get(contactId) !== date) {
			skipped.push({ contactId, date, reason: 'older-than-latest' });
			continue;
		}
		const id = pendingCheckInId(contactId, date);
		if (existingIds.has(id)) {
			skipped.push({ contactId, date, reason: 'already-proposed' });
			continue;
		}
		if (logged.has(`${contactId}|${date}`)) {
			skipped.push({ contactId, date, reason: 'already-logged' });
			continue;
		}
		const totals = new Map<Source, number>();
		for (const item of items) {
			totals.set(item.source, (totals.get(item.source) ?? 0) + item.mine + item.theirs);
		}
		const channel = [...totals].sort((a, b) => b[1] - a[1])[0]![0];
		records.push({
			id,
			kind: 'interaction',
			created_at: stamp,
			updated_at: stamp,
			deleted_at: null,
			data: {
				type: 'checkin',
				contactIds: [contactId],
				date,
				channel,
				place: '',
				note: noteFor(items, options.emailSubjects),
				source: 'auto',
				status: 'pending'
			}
		});
	}

	return {
		records,
		unmatched: [...unmatched.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate)),
		skipped,
		matchedBy
	};
}
