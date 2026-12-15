import { ApiError } from '../http/errors.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RequestContext } from '../types.ts';
import { notifyLiveRoom } from './live.ts';

const PAGE_PATH = /^\/pages\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isPagesPath(path: string) {
	return (
		path === '/pages' || path === '/pages/sync' || path === '/pages/feed' || PAGE_PATH.test(path)
	);
}

/**
 * The account's own pages. Pages are Yjs documents: their text changes only through
 * `/pages/:id/doc`, which also creates a page with its first update. These routes list
 * pages without their text and delete them.
 */
export async function handlePages(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	// Whole-text sync is retired. A client that still speaks it is told to update; its
	// pages stay on its device.
	if (path === '/pages' || path === '/pages/sync') {
		throw new ApiError(
			426,
			'Please refresh the app before syncing your pages. Your edits remain saved locally.'
		);
	}

	const active = await requireActiveSession(env, context);

	if (path === '/pages/feed') {
		if (request.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
		const since = new URL(request.url).searchParams.get('since');
		if (since !== null && !/^(0|[1-9]\d{0,17})$/.test(since)) {
			throw new ApiError(400, 'Invalid sync cursor.');
		}
		return supabaseRest(env, active, '/rpc/page_feed', {
			method: 'POST',
			schema: 'blank',
			body: { p_since: since }
		});
	}

	const pageId = PAGE_PATH.exec(path)![1]!.toLowerCase();
	if (request.method !== 'DELETE') throw new ApiError(405, 'Method not allowed.');
	const result = await supabaseRest<{ deleted?: boolean } | null>(env, active, '/rpc/delete_page', {
		method: 'POST',
		schema: 'blank',
		body: { p_page_id: pageId }
	});
	// A deleted page closes its live room; nobody can reopen it.
	if (result?.deleted) await notifyLiveRoom(env, pageId, { type: 'reauthorize', scope: 'all' });
	return { deleted: result?.deleted === true };
}
