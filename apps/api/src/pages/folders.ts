import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';

/**
 * Blank folders (issue #52): `GET /folders` lists the account's folders and where it filed its
 * pages (with `since`, only what changed since that server time), and `POST /folders` writes
 * one folder or one placement. The newer `updated_at` wins and a deleted folder is a tombstone,
 * so every device ends up with the same folders.
 */

export const FOLDERS_PATH = '/folders';
const SINCE_BUFFER_MS = 5000;
const FOLDER_COLUMNS = 'id,parent_id,name,created_at,updated_at,sync_updated_at,deleted_at';
const PLACEMENT_COLUMNS = 'page_id,folder_id,updated_at,sync_updated_at';
export const MAX_FOLDER_NAME_LENGTH = 80;

export interface RemoteFolder {
	id: string;
	parent_id: string | null;
	name: string;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
}

export interface RemotePlacement {
	page_id: string;
	folder_id: string | null;
	updated_at: string;
	sync_updated_at: string;
}

export async function handleFolders(request: Request, env: Env, context: RequestContext) {
	const active = await requireActiveSession(env, context);
	if (request.method === 'GET') {
		const since = new URL(request.url).searchParams.get('since');
		if (since !== null && !isTimestamp(since)) throw new ApiError(400, 'Invalid since timestamp.');
		const filter = since
			? `&sync_updated_at=gte.${new Date(Date.parse(since) - SINCE_BUFFER_MS).toISOString()}`
			: '';
		const user = `user_id=eq.${encodeURIComponent(active.userId)}`;
		const [folders, placements] = await Promise.all([
			supabaseRest<RemoteFolder[]>(
				env,
				active,
				`/folders?select=${FOLDER_COLUMNS}&${user}${filter}&order=sync_updated_at.asc`,
				{ schema: 'blank' }
			),
			supabaseRest<RemotePlacement[]>(
				env,
				active,
				`/page_placements?select=${PLACEMENT_COLUMNS}&${user}${filter}&order=sync_updated_at.asc`,
				{ schema: 'blank' }
			)
		]);
		return { folders, placements };
	}
	if (request.method === 'POST') {
		const body = await readJson<unknown>(request);
		if (!isObject(body)) throw new ApiError(400, 'Folder payload must be an object.');
		if (body.kind === 'folder') return writeFolder(env, active, normalizeFolder(body));
		if (body.kind === 'placement') return writePlacement(env, active, normalizePlacement(body));
		throw new ApiError(400, 'kind must be folder or placement.');
	}
	throw new ApiError(405, 'Method not allowed.');
}

export function normalizeFolder(body: Record<string, unknown>) {
	const { id, parent_id: parentId, created_at: createdAt, updated_at: updatedAt } = body;
	const deletedAt = body.deleted_at ?? null;
	const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
	if (typeof id !== 'string' || !isUuid(id)) throw new ApiError(400, 'Folder id must be a UUID.');
	if (
		parentId !== null &&
		parentId !== undefined &&
		(typeof parentId !== 'string' || !isUuid(parentId))
	) {
		throw new ApiError(400, 'parent_id must be a UUID or null.');
	}
	if (parentId === id) throw new ApiError(400, 'A folder cannot be its own parent.');
	if (!name || Array.from(name).length > MAX_FOLDER_NAME_LENGTH) {
		throw new ApiError(400, `Folder names are 1 to ${MAX_FOLDER_NAME_LENGTH} characters.`);
	}
	if (typeof createdAt !== 'string' || !isTimestamp(createdAt)) {
		throw new ApiError(400, 'Invalid created_at timestamp.');
	}
	if (typeof updatedAt !== 'string' || !isTimestamp(updatedAt)) {
		throw new ApiError(400, 'Invalid updated_at timestamp.');
	}
	if (deletedAt !== null && (typeof deletedAt !== 'string' || !isTimestamp(deletedAt))) {
		throw new ApiError(400, 'Invalid deleted_at timestamp.');
	}
	return {
		id: id.toLowerCase(),
		parent_id: typeof parentId === 'string' ? parentId.toLowerCase() : null,
		name,
		created_at: createdAt,
		updated_at: updatedAt,
		deleted_at: deletedAt as string | null
	};
}

export function normalizePlacement(body: Record<string, unknown>) {
	const { page_id: pageId, folder_id: folderId, updated_at: updatedAt } = body;
	if (typeof pageId !== 'string' || !isUuid(pageId)) {
		throw new ApiError(400, 'page_id must be a UUID.');
	}
	if (folderId !== null && (typeof folderId !== 'string' || !isUuid(folderId))) {
		throw new ApiError(400, 'folder_id must be a UUID or null.');
	}
	if (typeof updatedAt !== 'string' || !isTimestamp(updatedAt)) {
		throw new ApiError(400, 'Invalid updated_at timestamp.');
	}
	return {
		page_id: pageId.toLowerCase(),
		folder_id: typeof folderId === 'string' ? folderId.toLowerCase() : null,
		updated_at: updatedAt
	};
}

/** Writes a folder unless the stored one is newer, and returns what is stored. */
async function writeFolder(
	env: Env,
	active: StoredSession,
	folder: ReturnType<typeof normalizeFolder>
): Promise<RemoteFolder> {
	const path = `/folders?select=${FOLDER_COLUMNS}&id=eq.${folder.id}`;
	const [current] = await supabaseRest<RemoteFolder[]>(env, active, path, { schema: 'blank' });
	if (current && Date.parse(current.updated_at) >= Date.parse(folder.updated_at)) return current;
	const rows = await supabaseRest<RemoteFolder[]>(
		env,
		active,
		`/folders?select=${FOLDER_COLUMNS}&on_conflict=id`,
		{
			method: 'POST',
			schema: 'blank',
			prefer: 'resolution=merge-duplicates,return=representation',
			body: { ...folder, user_id: active.userId }
		}
	);
	// Another account's folder with this id is hidden by row-level security and not changed.
	if (!rows[0]) throw new ApiError(409, 'This folder id is already in use.');
	return rows[0];
}

/** Files a page unless a newer filing is stored, and returns what is stored. */
async function writePlacement(
	env: Env,
	active: StoredSession,
	placement: ReturnType<typeof normalizePlacement>
): Promise<RemotePlacement> {
	const user = `user_id=eq.${encodeURIComponent(active.userId)}`;
	const [current] = await supabaseRest<RemotePlacement[]>(
		env,
		active,
		`/page_placements?select=${PLACEMENT_COLUMNS}&${user}&page_id=eq.${placement.page_id}`,
		{ schema: 'blank' }
	);
	if (current && Date.parse(current.updated_at) >= Date.parse(placement.updated_at)) {
		return current;
	}
	const rows = await supabaseRest<RemotePlacement[]>(
		env,
		active,
		`/page_placements?select=${PLACEMENT_COLUMNS}&on_conflict=user_id,page_id`,
		{
			method: 'POST',
			schema: 'blank',
			prefer: 'resolution=merge-duplicates,return=representation',
			body: { ...placement, user_id: active.userId }
		}
	);
	return rows[0]!;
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
