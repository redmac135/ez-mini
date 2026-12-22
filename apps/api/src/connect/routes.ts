import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RemoteConnectRecord, RequestContext } from '../types.ts';

const SINCE_BUFFER_MS = 5000;
const RECORD_COLUMNS = 'id,user_id,kind,data,created_at,updated_at,sync_updated_at,deleted_at';
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 200;
/** Stays under the database's 32 KiB check on `data`, which counts its stored size. */
export const MAX_RECORD_DATA_BYTES = 24_000;

const CHANNEL_TYPES = new Set([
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
]);

export type ConnectCursor = { created_at: string; id: string };
export type ConnectRecordsPage = {
	records: RemoteConnectRecord[];
	nextCursor: ConnectCursor | null;
};

/**
 * ez-connect sync: `GET /connect/records` lists the account's records newest first in pages
 * (with `since`, only those changed since that server time), and `POST /connect/records` writes
 * one record. Like Journey entries, the newer `updated_at` wins and deletes are tombstones.
 */
export async function handleConnect(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const active = await requireActiveSession(env, context);
	const url = new URL(request.url);
	if (request.method === 'GET' && path === '/connect/records') {
		const params = new URLSearchParams({ select: RECORD_COLUMNS });
		params.set('order', 'created_at.desc,id.desc');
		const limitValue = url.searchParams.get('limit');
		const limit = limitValue === null ? DEFAULT_PAGE_SIZE : Number(limitValue);
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
			throw new ApiError(400, `limit must be an integer between 1 and ${MAX_PAGE_SIZE}.`);
		}
		params.set('limit', String(limit));
		const beforeCreatedAt = url.searchParams.get('before_created_at');
		const beforeId = url.searchParams.get('before_id');
		if (Boolean(beforeCreatedAt) !== Boolean(beforeId)) {
			throw new ApiError(400, 'before_created_at and before_id must be provided together.');
		}
		if (beforeCreatedAt && beforeId) {
			if (!isTimestamp(beforeCreatedAt) || !isUuid(beforeId)) {
				throw new ApiError(400, 'Invalid Connect pagination cursor.');
			}
			const before = new Date(beforeCreatedAt).toISOString();
			params.set('or', `(created_at.lt.${before},and(created_at.eq.${before},id.lt.${beforeId}))`);
		}
		const since = url.searchParams.get('since');
		if (since) {
			if (!isTimestamp(since)) throw new ApiError(400, 'Invalid since timestamp.');
			params.set(
				'sync_updated_at',
				`gte.${new Date(Date.parse(since) - SINCE_BUFFER_MS).toISOString()}`
			);
		}
		const records = await supabaseRest<RemoteConnectRecord[]>(env, active, `/records?${params}`, {
			schema: 'connect'
		});
		const last = records.at(-1);
		return {
			records,
			nextCursor:
				records.length === limit && last ? { created_at: last.created_at, id: last.id } : null
		} satisfies ConnectRecordsPage;
	}

	if (request.method === 'POST' && path === '/connect/records') {
		const body = await readJson<unknown>(request);
		const payload = normalizeConnectRecordPayload(body, active.userId);
		const expectedCursor = readExpectedSyncCursor(body);
		return upsertConnectRecord(env, active, payload, expectedCursor);
	}

	throw new ApiError(405, 'Method not allowed.');
}

async function upsertConnectRecord(
	env: Env,
	active: Awaited<ReturnType<typeof requireActiveSession>>,
	payload: Omit<RemoteConnectRecord, 'sync_updated_at'>,
	initialCursor: string | null
): Promise<RemoteConnectRecord> {
	let cursor = initialCursor;
	for (let attempt = 0; attempt < 5; attempt += 1) {
		if (cursor === null) {
			const inserted = await supabaseRest<RemoteConnectRecord[]>(
				env,
				active,
				`/records?select=${RECORD_COLUMNS}&on_conflict=id`,
				{
					method: 'POST',
					schema: 'connect',
					prefer: 'resolution=ignore-duplicates,return=representation',
					body: payload
				}
			);
			if (inserted.length) return inserted[0]!;
		}

		const currentRows = await supabaseRest<RemoteConnectRecord[]>(
			env,
			active,
			`/records?select=${RECORD_COLUMNS}&id=eq.${encodeURIComponent(payload.id)}&limit=1`,
			{ schema: 'connect' }
		);
		const current = currentRows[0];
		if (!current) {
			// Another account holds this id: row-level security hides it, and the insert above was
			// ignored as a duplicate. Refuse instead of retrying forever.
			if (cursor === null) throw new ApiError(409, 'This record id is already in use.');
			cursor = null;
			continue;
		}
		if (current.kind !== payload.kind) {
			throw new ApiError(409, 'A Connect record cannot change its kind.');
		}
		if (Date.parse(payload.updated_at) <= Date.parse(current.updated_at)) return current;

		cursor = current.sync_updated_at;
		const updated = await supabaseRest<RemoteConnectRecord[]>(
			env,
			active,
			`/records?select=${RECORD_COLUMNS}&id=eq.${encodeURIComponent(payload.id)}&sync_updated_at=eq.${encodeURIComponent(cursor)}`,
			{
				method: 'PATCH',
				schema: 'connect',
				prefer: 'return=representation',
				body: payload
			}
		);
		if (updated.length) return updated[0]!;
		cursor = null;
	}
	throw new ApiError(409, 'Connect record changed repeatedly during sync. Please retry.');
}

function readExpectedSyncCursor(body: unknown): string | null {
	if (!isObject(body)) return null;
	const cursor = body.sync_updated_at;
	if (cursor === undefined || cursor === null || cursor === '') return null;
	if (typeof cursor !== 'string' || !isTimestamp(cursor)) {
		throw new ApiError(400, 'Invalid sync_updated_at cursor.');
	}
	return cursor;
}

/** Checks a record from a client and keeps only the fields ez-connect knows. */
export function normalizeConnectRecordPayload(
	body: unknown,
	userId: string
): Omit<RemoteConnectRecord, 'sync_updated_at'> {
	if (!isObject(body)) throw new ApiError(400, 'Connect record payload must be an object.');
	const id = typeof body.id === 'string' ? body.id : '';
	const createdAt = typeof body.created_at === 'string' ? body.created_at : '';
	const updatedAt = typeof body.updated_at === 'string' ? body.updated_at : '';
	if (!isUuid(id) || !isTimestamp(createdAt) || !isTimestamp(updatedAt)) {
		throw new ApiError(
			400,
			'Record id must be a UUID and created_at and updated_at must be valid timestamps.'
		);
	}
	const deletedAt = body.deleted_at ?? null;
	if (deletedAt !== null && (typeof deletedAt !== 'string' || !isTimestamp(deletedAt))) {
		throw new ApiError(400, 'Invalid deleted_at timestamp.');
	}
	const kind = body.kind;
	let data: Record<string, unknown>;
	if (kind === 'contact') data = normalizeContactData(body.data);
	else if (kind === 'interaction') data = normalizeInteractionData(body.data);
	else throw new ApiError(400, 'Record kind must be contact or interaction.');
	if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_RECORD_DATA_BYTES) {
		throw new ApiError(413, 'This record is too large.');
	}
	return {
		id,
		user_id: userId,
		kind,
		data,
		created_at: createdAt,
		updated_at: updatedAt,
		deleted_at: deletedAt as string | null
	};
}

function normalizeContactData(value: unknown) {
	if (!isObject(value)) throw new ApiError(400, 'Contact data must be an object.');
	const channelsValue = value.channels ?? [];
	if (!Array.isArray(channelsValue) || channelsValue.length > 30) {
		throw new ApiError(400, 'Contact channels must be a list of at most 30.');
	}
	const channels = channelsValue.map((channel) => {
		if (!isObject(channel)) throw new ApiError(400, 'Each channel must be an object.');
		if (typeof channel.type !== 'string' || !CHANNEL_TYPES.has(channel.type)) {
			throw new ApiError(400, 'Unknown channel type.');
		}
		return {
			id: requiredText(channel.id, 'Channel id', 64),
			type: channel.type,
			value: text(channel.value, 'Channel value', 500),
			...(channel.label !== undefined ? { label: text(channel.label, 'Channel label', 60) } : {})
		};
	});
	const pinned = value.pinnedChannelId ?? null;
	if (pinned !== null && typeof pinned !== 'string') {
		throw new ApiError(400, 'pinnedChannelId must be a string or null.');
	}
	return {
		firstName: text(value.firstName, 'First name', 200),
		lastName: text(value.lastName, 'Last name', 200),
		company: text(value.company, 'Company', 200),
		howWeMet: text(value.howWeMet, 'How you met', 500),
		tags: tags(value.tags),
		channels,
		pinnedChannelId: pinned,
		checkInDays: days(value.checkInDays, 'checkInDays'),
		meetupDays: days(value.meetupDays, 'meetupDays'),
		birthday: optionalPattern(value.birthday, /^(\d{4}-)?\d{2}-\d{2}$/, 'birthday'),
		city: text(value.city, 'City', 200),
		location: location(value.location),
		timeZone: optionalPattern(value.timeZone, /^[A-Za-z0-9_+\-/]{1,64}$/, 'timeZone'),
		notes: text(value.notes, 'Notes', 5000),
		snoozedUntil: optionalPattern(value.snoozedUntil, /^\d{4}-\d{2}-\d{2}$/, 'snoozedUntil'),
		meetsRegularly: flag(value.meetsRegularly, 'meetsRegularly')
	};
}

function normalizeInteractionData(value: unknown) {
	if (!isObject(value)) throw new ApiError(400, 'Interaction data must be an object.');
	if (value.type !== 'checkin' && value.type !== 'meetup') {
		throw new ApiError(400, 'Interaction type must be checkin or meetup.');
	}
	if (
		!Array.isArray(value.contactIds) ||
		value.contactIds.length > 100 ||
		!value.contactIds.every((id) => typeof id === 'string' && isUuid(id))
	) {
		throw new ApiError(400, 'contactIds must be a list of at most 100 UUIDs.');
	}
	const date = value.date;
	if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
		throw new ApiError(400, 'Interaction date must be YYYY-MM-DD.');
	}
	const source = value.source ?? 'manual';
	if (source !== 'manual' && source !== 'auto') throw new ApiError(400, 'Unknown source.');
	const status = value.status ?? 'confirmed';
	if (status !== 'confirmed' && status !== 'pending' && status !== 'dismissed') {
		throw new ApiError(400, 'Unknown status.');
	}
	const channel = value.channel ?? null;
	return {
		type: value.type,
		contactIds: [...new Set(value.contactIds as string[])],
		date,
		channel: channel === null ? null : text(channel, 'Channel', 40),
		place: text(value.place, 'Place', 200),
		note: text(value.note, 'Note', 1000),
		source,
		status
	};
}

function text(value: unknown, name: string, max: number) {
	if (value === undefined || value === null) return '';
	if (typeof value !== 'string') throw new ApiError(400, `${name} must be text.`);
	if (value.length > max) throw new ApiError(400, `${name} is longer than ${max} characters.`);
	return value;
}

function requiredText(value: unknown, name: string, max: number) {
	const result = text(value, name, max);
	if (!result) throw new ApiError(400, `${name} is required.`);
	return result;
}

function days(value: unknown, name: string) {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 3650) {
		throw new ApiError(400, `${name} must be a whole number of days from 1 to 3650, or null.`);
	}
	return value;
}

/** Where the contact's city is, as `{ lat, lon }` in degrees, or null. */
/** Up to 20 short labels; repeats that differ only in case are dropped. */
function tags(value: unknown) {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > 20) {
		throw new ApiError(400, 'Contact tags must be a list of at most 20.');
	}
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of value) {
		const tag = text(item, 'Tag', 40).trim().replace(/\s+/g, ' ');
		if (!tag || seen.has(tag.toLowerCase())) continue;
		seen.add(tag.toLowerCase());
		out.push(tag);
	}
	return out;
}

function flag(value: unknown, name: string) {
	if (value === undefined || value === null) return false;
	if (typeof value !== 'boolean') throw new ApiError(400, `${name} must be true or false.`);
	return value;
}

function location(value: unknown) {
	if (value === undefined || value === null) return null;
	if (
		!isObject(value) ||
		typeof value.lat !== 'number' ||
		typeof value.lon !== 'number' ||
		!Number.isFinite(value.lat) ||
		!Number.isFinite(value.lon) ||
		Math.abs(value.lat) > 90 ||
		Math.abs(value.lon) > 180
	) {
		throw new ApiError(400, 'location must be { lat, lon } in degrees, or null.');
	}
	return { lat: value.lat, lon: value.lon };
}

function optionalPattern(value: unknown, pattern: RegExp, name: string) {
	if (value === undefined || value === null || value === '') return null;
	if (typeof value !== 'string' || !pattern.test(value)) {
		throw new ApiError(400, `Invalid ${name}.`);
	}
	return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: string) {
	return Number.isFinite(Date.parse(value));
}

function isUuid(value: string) {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
