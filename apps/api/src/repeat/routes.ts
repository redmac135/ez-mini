import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { supabaseRest } from '../supabase/client.ts';
import type {
	Env,
	RemoteRepeatCompletionRow,
	RemoteRepeatHabitRow,
	RequestContext
} from '../types.ts';

const SINCE_BUFFER_MS = 5000;
/** Rows per read of the database, which returns at most 1,000 and doesn't say when it left some out. */
const READ_SIZE = 500;
const HABIT_COLUMNS =
	'id,user_id,title,target_count,recurrence,replaces_habit_id,archived_at,deleted_at,created_at,updated_at,sync_updated_at';
const COMPLETION_COLUMNS =
	'user_id,habit_id,completed_on,count,created_at,updated_at,sync_updated_at';

export async function handleRepeat(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const active = await requireActiveSession(env, context);
	const url = new URL(request.url);

	if (request.method === 'GET' && path === '/repeat/habits') {
		const params = buildListParams(url, HABIT_COLUMNS);
		params.append('order', 'created_at.asc');
		params.append('order', 'id.asc');
		return readAll<RemoteRepeatHabitRow>(env, active, 'habits', params);
	}

	if (request.method === 'POST' && path === '/repeat/habits') {
		const body = await readJson<Partial<RemoteRepeatHabitRow>>(request);
		const payload = normalizeHabitPayload(body, active.userId);
		return storeNewest<RemoteRepeatHabitRow>(env, active, {
			table: 'habits',
			columns: HABIT_COLUMNS,
			key: { id: payload.id },
			payload,
			cursor: readCursor(body)
		});
	}

	if (request.method === 'GET' && path === '/repeat/completions') {
		const params = buildListParams(url, COMPLETION_COLUMNS);
		params.append('order', 'completed_on.asc');
		params.append('order', 'habit_id.asc');
		return readAll<RemoteRepeatCompletionRow>(env, active, 'completions', params);
	}

	if (request.method === 'POST' && path === '/repeat/completions') {
		const body = await readJson<Partial<RemoteRepeatCompletionRow>>(request);
		const payload = normalizeCompletionPayload(body, active.userId);
		return storeNewest<RemoteRepeatCompletionRow>(env, active, {
			table: 'completions',
			columns: COMPLETION_COLUMNS,
			key: { habit_id: payload.habit_id, completed_on: payload.completed_on },
			payload,
			cursor: readCursor(body)
		});
	}

	throw new ApiError(405, 'Method not allowed.');
}

type ActiveSession = Awaited<ReturnType<typeof requireActiveSession>>;

/** Reads every row that `params` asks for, a part at a time. */
async function readAll<Row>(
	env: Env,
	active: ActiveSession,
	table: string,
	params: URLSearchParams
) {
	const rows: Row[] = [];
	params.set('limit', String(READ_SIZE));
	while (true) {
		params.set('offset', String(rows.length));
		const part = await supabaseRest<Row[]>(env, active, `/${table}?${params}`, {
			schema: 'repeat'
		});
		rows.push(...part);
		if (part.length < READ_SIZE) return rows;
	}
}

/**
 * Stores a row unless the server has a newer edit of it, and returns what the server then holds, as
 * journey does. `cursor` is the version the device last saw; without one the row may be new.
 */
async function storeNewest<Row extends { updated_at: string; sync_updated_at: string }>(
	env: Env,
	active: ActiveSession,
	options: {
		table: string;
		columns: string;
		key: Record<string, string>;
		payload: Omit<Row, 'sync_updated_at'>;
		cursor: string | null;
	}
): Promise<Row> {
	const { table, columns, key, payload } = options;
	const row = Object.entries(key)
		.map(([name, value]) => `&${name}=eq.${encodeURIComponent(value)}`)
		.join('');
	let mayBeNew = options.cursor === null;
	for (let attempt = 0; attempt < 5; attempt += 1) {
		if (mayBeNew) {
			const [inserted] = await supabaseRest<Row[]>(
				env,
				active,
				`/${table}?select=${columns}&on_conflict=${Object.keys(key).join(',')}`,
				{
					method: 'POST',
					schema: 'repeat',
					prefer: 'resolution=ignore-duplicates,return=representation',
					body: payload
				}
			);
			if (inserted) return inserted;
		}
		const [current] = await supabaseRest<Row[]>(
			env,
			active,
			`/${table}?select=${columns}${row}&limit=1`,
			{ schema: 'repeat' }
		);
		mayBeNew = !current;
		if (!current) continue;
		if (Date.parse(payload.updated_at) <= Date.parse(current.updated_at)) return current;
		const [updated] = await supabaseRest<Row[]>(
			env,
			active,
			`/${table}?select=${columns}${row}&sync_updated_at=eq.${encodeURIComponent(current.sync_updated_at)}`,
			{
				method: 'PATCH',
				schema: 'repeat',
				prefer: 'return=representation',
				body: payload
			}
		);
		if (updated) return updated;
	}
	throw new ApiError(409, 'This changed repeatedly during sync. Please retry.');
}

function readCursor(body: { sync_updated_at?: unknown }) {
	const cursor = body.sync_updated_at;
	if (cursor === undefined || cursor === null || cursor === '') return null;
	if (typeof cursor !== 'string' || !Number.isFinite(Date.parse(cursor))) {
		throw new ApiError(400, 'Invalid sync_updated_at cursor.');
	}
	return cursor;
}

export function normalizeHabitPayload(
	body: Partial<RemoteRepeatHabitRow>,
	userId: string
): Omit<RemoteRepeatHabitRow, 'sync_updated_at'> {
	const id = typeof body.id === 'string' ? body.id : '';
	const title = typeof body.title === 'string' ? body.title : '';
	const targetCount = typeof body.target_count === 'number' ? body.target_count : 0;
	const recurrence = body.recurrence;
	const replacesHabitId =
		typeof body.replaces_habit_id === 'string' || body.replaces_habit_id === null
			? body.replaces_habit_id
			: null;
	const archivedAt =
		typeof body.archived_at === 'string' || body.archived_at === null ? body.archived_at : null;
	const deletedAt =
		typeof body.deleted_at === 'string' || body.deleted_at === null ? body.deleted_at : null;
	const createdAt = typeof body.created_at === 'string' ? body.created_at : '';
	const updatedAt = typeof body.updated_at === 'string' ? body.updated_at : '';

	if (!id || !title.trim() || targetCount <= 0 || !createdAt || !updatedAt || !recurrence) {
		throw new ApiError(
			400,
			'Habit id, title, target_count, recurrence, and timestamps are required.'
		);
	}

	return {
		id,
		user_id: userId,
		title,
		target_count: targetCount,
		recurrence,
		replaces_habit_id: replacesHabitId,
		archived_at: archivedAt,
		deleted_at: deletedAt,
		created_at: createdAt,
		updated_at: updatedAt
	};
}

export function normalizeCompletionPayload(
	body: Partial<RemoteRepeatCompletionRow>,
	userId: string
): Omit<RemoteRepeatCompletionRow, 'sync_updated_at'> {
	const habitId = typeof body.habit_id === 'string' ? body.habit_id : '';
	const completedOn = typeof body.completed_on === 'string' ? body.completed_on : '';
	const count = typeof body.count === 'number' ? body.count : -1;
	const createdAt = typeof body.created_at === 'string' ? body.created_at : '';
	const updatedAt = typeof body.updated_at === 'string' ? body.updated_at : '';

	if (!habitId || !completedOn || count < 0 || !createdAt || !updatedAt) {
		throw new ApiError(
			400,
			'Completion habit_id, completed_on, count, and timestamps are required.'
		);
	}

	return {
		user_id: userId,
		habit_id: habitId,
		completed_on: completedOn,
		count,
		created_at: createdAt,
		updated_at: updatedAt
	};
}

function buildListParams(url: URL, columns: string) {
	const params = new URLSearchParams();
	params.set('select', columns);
	const since = url.searchParams.get('since');
	if (since) {
		const sinceDate = new Date(since);
		if (Number.isNaN(sinceDate.getTime())) {
			throw new ApiError(400, 'Invalid since timestamp.');
		}
		params.set(
			'sync_updated_at',
			`gte.${new Date(sinceDate.getTime() - SINCE_BUFFER_MS).toISOString()}`
		);
	}
	return params;
}
