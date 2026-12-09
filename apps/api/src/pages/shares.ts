import { ApiError } from '../http/errors.ts';
import { getCorsHeaders } from '../http/cors.ts';
import { inviteToPage } from './invitations.ts';
import { readJson } from '../http/json.ts';
import { requireActiveSession } from '../auth/session-store.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RequestContext } from '../types.ts';
import { notifyLiveRoom } from './live.ts';

export type PageShareRole = 'view' | 'edit';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;
const SHARES_PATH = /^\/pages\/([^/]+)\/shares(?:\/([^/]+))?$/;
const INVITATIONS_PATH = /^\/pages\/([^/]+)\/invitations$/;

export function isPageSharePath(path: string) {
	return (
		path === '/pages/shared' ||
		path === '/pages/shares/lookup' ||
		SHARES_PATH.test(path) ||
		INVITATIONS_PATH.test(path)
	);
}

/**
 * Sharing a Blank page by email. The database functions are the access-control
 * authority; the Worker validates input so malformed requests never reach them.
 */
export async function handlePageShares(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const active = await requireActiveSession(env, context);

	if (path === '/pages/shares/lookup') {
		if (request.method !== 'POST') throw new ApiError(405, 'Method not allowed.');
		const body = await readJson<Record<string, unknown> | null>(request);
		return supabaseRest(env, active, '/rpc/lookup_share_recipient', {
			method: 'POST',
			schema: 'blank',
			body: { p_email: normalizeShareEmail(body?.email) }
		});
	}

	if (path === '/pages/shared') {
		if (request.method === 'GET') {
			return supabaseRest(env, active, '/rpc/shared_pages', {
				method: 'POST',
				schema: 'blank',
				body: {}
			});
		}
		if (request.method === 'POST') {
			const body = await readJson<Record<string, unknown>>(request);
			const expectedRevision = body.expected_revision;
			if (
				typeof expectedRevision !== 'number' ||
				!Number.isSafeInteger(expectedRevision) ||
				expectedRevision < 1
			) {
				throw new ApiError(400, 'Expected revision is required. Refresh the page and try again.');
			}
			return supabaseRest(env, active, '/rpc/write_shared_page', {
				method: 'POST',
				schema: 'blank',
				body: { p_page: normalizeSharedPageEdit(body), p_expected_revision: expectedRevision }
			});
		}
		throw new ApiError(405, 'Method not allowed.');
	}

	const invitation = INVITATIONS_PATH.exec(path);
	if (invitation) {
		if (request.method !== 'POST') throw new ApiError(405, 'Method not allowed.');
		if (
			request.headers.has('origin') &&
			!getCorsHeaders(request, env).has('access-control-allow-origin')
		) {
			throw new ApiError(403, 'App origin is not allowed.');
		}
		const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
		if (contentType !== 'application/json') throw new ApiError(415, 'Expected a JSON request.');
		const pageId = normalizePageId(decodePathSegment(invitation[1]));
		const body = await readJson<Record<string, unknown> | null>(request);
		const result = await inviteToPage(
			env,
			active,
			pageId,
			normalizeShareEmail(body?.email),
			normalizeShareRole(body?.role)
		);
		await reauthorizeLiveRoom(env, pageId);
		return result;
	}

	const match = SHARES_PATH.exec(path)!;
	const pageId = normalizePageId(decodePathSegment(match[1]));
	const emailSegment = match[2];

	if (emailSegment === undefined) {
		if (request.method === 'GET') {
			return supabaseRest(env, active, '/rpc/list_page_shares', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId }
			});
		}
		if (request.method === 'PUT') {
			const body = await readJson<Record<string, unknown> | null>(request);
			const result = await supabaseRest<{ no_account?: boolean; share?: unknown }>(
				env,
				active,
				'/rpc/share_existing_page',
				{
					method: 'POST',
					schema: 'blank',
					body: {
						p_page_id: pageId,
						p_email: normalizeShareEmail(body?.email),
						p_role: normalizeShareRole(body?.role)
					}
				}
			);
			if (result?.no_account === true) throw new ApiError(422, 'No ez account');
			await reauthorizeLiveRoom(env, pageId);
			return result;
		}
		throw new ApiError(405, 'Method not allowed.');
	}

	if (request.method === 'DELETE') {
		const result = await supabaseRest(env, active, '/rpc/unshare_page', {
			method: 'POST',
			schema: 'blank',
			body: { p_page_id: pageId, p_email: normalizeShareEmail(decodePathSegment(emailSegment)) }
		});
		await reauthorizeLiveRoom(env, pageId);
		return result;
	}
	throw new ApiError(405, 'Method not allowed.');
}

/**
 * Collaborators connected to the page's live room reconnect, so a changed or removed share
 * takes effect at once instead of when their connection's authorization runs out.
 */
function reauthorizeLiveRoom(env: Env, pageId: string) {
	return notifyLiveRoom(env, pageId, { type: 'reauthorize', scope: 'shared' });
}

export function normalizeShareEmail(value: unknown) {
	const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
	if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
		throw new ApiError(400, 'Enter a valid email address.');
	}
	return email;
}

export function normalizeShareRole(value: unknown): PageShareRole {
	if (value !== 'view' && value !== 'edit') {
		throw new ApiError(400, 'Share role must be view or edit.');
	}
	return value;
}

/** Editors may change only the title and content; ownership and deletion stay with the owner. */
export function normalizeSharedPageEdit(body: Record<string, unknown>) {
	const id = normalizePageId(body.id);
	if (typeof body.title !== 'string' || typeof body.content !== 'string') {
		throw new ApiError(400, 'Page title and content are required.');
	}
	const updatedAt = body.updated_at;
	if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) {
		throw new ApiError(400, 'Page updated_at is required.');
	}
	return { id, title: body.title, content: body.content, updated_at: updatedAt };
}

function normalizePageId(value: unknown) {
	if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
		throw new ApiError(400, 'Invalid page id.');
	}
	return value.toLowerCase();
}

function decodePathSegment(segment: string) {
	try {
		return decodeURIComponent(segment);
	} catch {
		throw new ApiError(400, 'Invalid path.');
	}
}
