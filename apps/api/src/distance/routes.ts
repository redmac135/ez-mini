import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RemoteDistancePage, RequestContext } from '../types.ts';

const SINCE_BUFFER_MS = 5000;
const PAGE_COLUMNS = 'id,user_id,data,created_at,updated_at,sync_updated_at,deleted_at';
const DEFAULT_LIST_SIZE = 100;
const MAX_LIST_SIZE = 200;
export const MAX_PAGE_TEXT = 16_000;
export const MAX_PAGE_NAME = 120;
export const MAX_POSITIONS = 600;
/** Stays under the database's 64 KiB check on `data`, which counts its stored size. */
export const MAX_PAGE_DATA_BYTES = 48_000;

export type DistanceCursor = { created_at: string; id: string };
export type DistancePagesList = {
	pages: RemoteDistancePage[];
	nextCursor: DistanceCursor | null;
};

/**
 * distance sync: `GET /distance/pages` lists the account's pages newest first in batches (with
 * `since`, only those changed since that server time), and `POST /distance/pages` writes one.
 * Like connect records, the newer `updated_at` wins and deletes are tombstones.
 */
export async function handleDistance(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const active = await requireActiveSession(env, context);
	const url = new URL(request.url);
	if (request.method === 'GET' && path === '/distance/pages') {
		const params = new URLSearchParams({ select: PAGE_COLUMNS });
		params.set('order', 'created_at.desc,id.desc');
		const limitValue = url.searchParams.get('limit');
		const limit = limitValue === null ? DEFAULT_LIST_SIZE : Number(limitValue);
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_SIZE) {
			throw new ApiError(400, `limit must be an integer between 1 and ${MAX_LIST_SIZE}.`);
		}
		params.set('limit', String(limit));
		const beforeCreatedAt = url.searchParams.get('before_created_at');
		const beforeId = url.searchParams.get('before_id');
		if (Boolean(beforeCreatedAt) !== Boolean(beforeId)) {
			throw new ApiError(400, 'before_created_at and before_id must be provided together.');
		}
		if (beforeCreatedAt && beforeId) {
			if (!isTimestamp(beforeCreatedAt) || !isUuid(beforeId)) {
				throw new ApiError(400, 'Invalid distance pagination cursor.');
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
		const pages = await supabaseRest<RemoteDistancePage[]>(env, active, `/pages?${params}`, {
			schema: 'distance'
		});
		const last = pages.at(-1);
		return {
			pages,
			nextCursor:
				pages.length === limit && last ? { created_at: last.created_at, id: last.id } : null
		} satisfies DistancePagesList;
	}

	if (request.method === 'POST' && path === '/distance/pages') {
		const body = await readJson<unknown>(request);
		const payload = normalizeDistancePagePayload(body, active.userId);
		return upsertDistancePage(env, active, payload, readExpectedSyncCursor(body));
	}

	throw new ApiError(405, 'Method not allowed.');
}

async function upsertDistancePage(
	env: Env,
	active: Awaited<ReturnType<typeof requireActiveSession>>,
	payload: Omit<RemoteDistancePage, 'sync_updated_at'>,
	initialCursor: string | null
): Promise<RemoteDistancePage> {
	let cursor = initialCursor;
	for (let attempt = 0; attempt < 5; attempt += 1) {
		if (cursor === null) {
			const inserted = await supabaseRest<RemoteDistancePage[]>(
				env,
				active,
				`/pages?select=${PAGE_COLUMNS}&on_conflict=id`,
				{
					method: 'POST',
					schema: 'distance',
					prefer: 'resolution=ignore-duplicates,return=representation',
					body: payload
				}
			);
			if (inserted.length) return inserted[0]!;
		}

		const currentRows = await supabaseRest<RemoteDistancePage[]>(
			env,
			active,
			`/pages?select=${PAGE_COLUMNS}&id=eq.${encodeURIComponent(payload.id)}&limit=1`,
			{ schema: 'distance' }
		);
		const current = currentRows[0];
		if (!current) {
			// Another account holds this id: row-level security hides it, and the insert above was
			// ignored as a duplicate. Refuse instead of retrying forever.
			if (cursor === null) throw new ApiError(409, 'This page id is already in use.');
			cursor = null;
			continue;
		}
		if (Date.parse(payload.updated_at) <= Date.parse(current.updated_at)) return current;

		cursor = current.sync_updated_at;
		const updated = await supabaseRest<RemoteDistancePage[]>(
			env,
			active,
			`/pages?select=${PAGE_COLUMNS}&id=eq.${encodeURIComponent(payload.id)}&sync_updated_at=eq.${encodeURIComponent(cursor)}`,
			{
				method: 'PATCH',
				schema: 'distance',
				prefer: 'return=representation',
				body: payload
			}
		);
		if (updated.length) return updated[0]!;
		cursor = null;
	}
	throw new ApiError(409, 'This page changed repeatedly during sync. Please retry.');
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

/** Checks a page from a client and keeps only the fields distance knows. */
export function normalizeDistancePagePayload(
	body: unknown,
	userId: string
): Omit<RemoteDistancePage, 'sync_updated_at'> {
	if (!isObject(body)) throw new ApiError(400, 'Page payload must be an object.');
	const id = typeof body.id === 'string' ? body.id : '';
	const createdAt = typeof body.created_at === 'string' ? body.created_at : '';
	const updatedAt = typeof body.updated_at === 'string' ? body.updated_at : '';
	if (!isUuid(id) || !isTimestamp(createdAt) || !isTimestamp(updatedAt)) {
		throw new ApiError(
			400,
			'Page id must be a UUID and created_at and updated_at must be valid timestamps.'
		);
	}
	const deletedAt = body.deleted_at ?? null;
	if (deletedAt !== null && (typeof deletedAt !== 'string' || !isTimestamp(deletedAt))) {
		throw new ApiError(400, 'Invalid deleted_at timestamp.');
	}
	const value = body.data;
	if (!isObject(value)) throw new ApiError(400, 'Page data must be an object.');
	const data = {
		name: text(value.name, 'Page name', MAX_PAGE_NAME),
		text: text(value.text, 'Page text', MAX_PAGE_TEXT),
		positions: positions(value.positions)
	};
	if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_PAGE_DATA_BYTES) {
		throw new ApiError(413, 'This page is too large.');
	}
	return {
		id,
		user_id: userId,
		data,
		created_at: createdAt,
		updated_at: updatedAt,
		deleted_at: deletedAt as string | null
	};
}

function positions(value: unknown) {
	if (value === undefined || value === null) return {};
	if (!isObject(value)) throw new ApiError(400, 'positions must be an object.');
	const entries = Object.entries(value);
	if (entries.length > MAX_POSITIONS) {
		throw new ApiError(400, `A page holds at most ${MAX_POSITIONS} positions.`);
	}
	const out: Record<string, { x: number; y: number }> = {};
	for (const [id, point] of entries) {
		if (id.length > 200) throw new ApiError(400, 'A position key is too long.');
		if (
			!isObject(point) ||
			typeof point.x !== 'number' ||
			typeof point.y !== 'number' ||
			!Number.isFinite(point.x) ||
			!Number.isFinite(point.y) ||
			Math.abs(point.x) > 1e6 ||
			Math.abs(point.y) > 1e6
		) {
			throw new ApiError(400, 'Each position must be { x, y } in px.');
		}
		out[id] = { x: Math.round(point.x), y: Math.round(point.y) };
	}
	return out;
}

function text(value: unknown, name: string, max: number) {
	if (value === undefined || value === null) return '';
	if (typeof value !== 'string') throw new ApiError(400, `${name} must be text.`);
	if (value.length > max) throw new ApiError(400, `${name} is longer than ${max} characters.`);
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
