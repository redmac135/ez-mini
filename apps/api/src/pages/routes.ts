import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RemotePageRow, RequestContext } from '../types.ts';
import { notifyLiveRoom } from './live.ts';

export async function handlePages(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const active = await requireActiveSession(env, context);
	const url = new URL(request.url);

	if (request.method === 'GET' && path === '/pages/sync') {
		const since = url.searchParams.get('since');
		if (since !== null && !/^\d+$/.test(since)) {
			throw new ApiError(400, 'Invalid sync cursor.');
		}
		return supabaseRest(env, active, '/rpc/sync_pages', {
			method: 'POST',
			schema: 'blank',
			body: { p_since: since }
		});
	}

	if (request.method === 'POST' && path === '/pages/sync') {
		const body = await readJson<Partial<RemotePageRow> & { expected_revision?: number | null }>(
			request
		);
		if (
			body.expected_revision !== null &&
			(!Number.isSafeInteger(body.expected_revision) || body.expected_revision! < 1)
		) {
			throw new ApiError(400, 'Expected revision is required. Refresh the app and try again.');
		}
		// A page with a CRDT document only accepts tombstone and timestamp changes here;
		// its title and text change through /pages/:id/doc.
		const payload =
			(body as { metadata_only?: unknown }).metadata_only === true
				? normalizePageMetadataPayload(body, active.userId)
				: normalizePagePayload(body, active.userId);
		const result = await supabaseRest<{ conflict?: boolean } | null>(
			env,
			active,
			'/rpc/write_page',
			{
				method: 'POST',
				schema: 'blank',
				body: { p_page: payload, p_expected_revision: body.expected_revision }
			}
		);
		// A deleted page closes its live room; nobody can reopen it.
		if (payload.deleted_at !== null && result?.conflict === false) {
			await notifyLiveRoom(env, payload.id, { type: 'reauthorize', scope: 'all' });
		}
		return result;
	}

	// Old clients can discard dirty drafts on a read, before attempting a write.
	// Reject both sides of the legacy protocol rather than allowing an unsafe pull.
	if ((request.method === 'GET' || request.method === 'POST') && path === '/pages') {
		throw new ApiError(
			426,
			'Please refresh the app before syncing your pages. Your edits remain saved locally.'
		);
	}

	throw new ApiError(405, 'Method not allowed.');
}

export function normalizePagePayload(body: Partial<RemotePageRow>, userId: string): RemotePageRow {
	const id = typeof body.id === 'string' ? body.id : '';
	const title = typeof body.title === 'string' ? body.title : '';
	const content = typeof body.content === 'string' ? body.content : '';
	const createdAt = typeof body.created_at === 'string' ? body.created_at : '';
	const updatedAt = typeof body.updated_at === 'string' ? body.updated_at : '';
	const deletedAt =
		typeof body.deleted_at === 'string' || body.deleted_at === null ? body.deleted_at : null;
	if (!id || !createdAt || !updatedAt) {
		throw new ApiError(400, 'Page id, created_at, and updated_at are required.');
	}

	return {
		id,
		user_id: userId,
		title,
		content,
		created_at: createdAt,
		updated_at: updatedAt,
		deleted_at: deletedAt
	};
}

export function normalizePageMetadataPayload(body: Partial<RemotePageRow>, userId: string) {
	const page = normalizePagePayload(body, userId);
	return {
		id: page.id,
		user_id: page.user_id,
		created_at: page.created_at,
		updated_at: page.updated_at,
		deleted_at: page.deleted_at
	};
}
