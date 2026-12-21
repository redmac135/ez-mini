/**
 * What the tracker keeps from a chat. It never keeps what anyone wrote: a reader turns each
 * message into a time, a side (yours or theirs) and a kind, and drops the text. The one
 * exception is an email's subject line, kept only when `emailSubjects` is on.
 */

export const SOURCES = ['whatsapp', 'instagram', 'discord', 'imessage', 'email'] as const;
export type Source = (typeof SOURCES)[number];

export const SOURCE_LABELS: Record<Source, string> = {
	whatsapp: 'WhatsApp',
	instagram: 'Instagram',
	discord: 'Discord',
	imessage: 'iMessage',
	email: 'email'
};

/**
 * - `message`: something someone wrote or sent (text, photo, voice note, link);
 * - `reaction`: a like, tapback or emoji reaction to a message;
 * - `story-reply`: a reply or reaction to someone's story, which alone is not a catch-up;
 * - `system`: missed calls, joins, encryption notices and other app lines.
 */
export type MessageKind = 'message' | 'reaction' | 'story-reply' | 'system';

export type TrackedMessage = {
	/** Milliseconds since the epoch. */
	at: number;
	fromMe: boolean;
	kind: MessageKind;
	/** Email only, and only with `emailSubjects` on. */
	subject?: string;
};

/** Whatever a source tells us about the other person; any field may be missing. */
export type Identity = {
	name?: string;
	phone?: string;
	email?: string;
	instagram?: string;
	discordId?: string;
	discordUsername?: string;
};

export type Thread = {
	source: Source;
	/** Stable within a source, such as a chat file name or a Discord channel id. */
	key: string;
	isGroup: boolean;
	/** The other person in a one-to-one chat. */
	counterpart: Identity;
	/**
	 * True when the source only holds your side (a Discord data package has only the
	 * messages you sent), so a back-and-forth cannot be seen.
	 */
	oneSided?: boolean;
	messages: TrackedMessage[];
};

/** The slice of a connect contact the tracker reads. */
export type ContactLike = {
	id: string;
	deleted?: boolean;
	firstName: string;
	lastName: string;
	channels: Array<{ type: string; value: string }>;
};

/** A row of `connect.records` as `GET /v1/connect/records` returns it. */
export type RemoteRecord = {
	id: string;
	user_id?: string;
	kind: 'contact' | 'interaction';
	data: Record<string, unknown>;
	created_at: string;
	updated_at: string;
	sync_updated_at?: string;
	deleted_at: string | null;
};

/** The body of `POST /v1/connect/records` for a pending check-in. */
export type PendingCheckInPayload = {
	id: string;
	kind: 'interaction';
	created_at: string;
	updated_at: string;
	deleted_at: null;
	data: {
		type: 'checkin';
		contactIds: string[];
		date: string;
		channel: string;
		place: '';
		note: string;
		source: 'auto';
		status: 'pending';
	};
};
