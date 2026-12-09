import { requireActiveSession } from '../auth/session-store.ts';
import { getCorsHeaders } from '../http/cors.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { supabaseRest, supabaseRestPublic } from '../supabase/client.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';

const PAGE_ROUTE = /^\/pages\/([^/]+)\/(links(?:\/(view|edit))?|slug)$/;

export function isPageLinkPath(path: string) {
	return PAGE_ROUTE.test(path);
}

export function isLinkVisitorPath(path: string) {
	return path === '/links/resolve' || /^\/links\/[^/]+\/doc$/.test(path);
}

export async function handlePageLinks(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string
) {
	const match = PAGE_ROUTE.exec(path)!;
	const pageId = decodePageId(match[1]!);
	const action = match[2]!;
	const active = await requireActiveSession(env, context);

	if (action === 'links' || action === 'links/view' || action === 'links/edit') {
		const role = match[3];
		if (request.method === 'GET' && action === 'links') {
			return supabaseRest(env, active, '/rpc/list_page_links', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId }
			});
		}
		if (request.method === 'POST' && action === 'links') {
			assertJsonRequest(request, env);
			const body = await readJson<Record<string, unknown> | null>(request);
			if (body?.role !== 'view' && body?.role !== 'edit')
				throw new ApiError(400, 'Invalid link access level.');
			return supabaseRest(env, active, '/rpc/create_page_link', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId, p_role: body.role }
			});
		}
		if (request.method === 'DELETE' && role) {
			return supabaseRest(env, active, '/rpc/revoke_page_link', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId, p_role: role }
			});
		}
		throw new ApiError(405, 'Method not allowed.');
	}

	if (request.method === 'GET') {
		const slug = new URL(request.url).searchParams.get('slug');
		return supabaseRest(
			env,
			active,
			slug === null ? '/rpc/get_page_slug' : '/rpc/check_page_slug',
			{
				method: 'POST',
				schema: 'blank',
				body: slug === null ? { p_page_id: pageId } : { p_page_id: pageId, p_slug: slug }
			}
		);
	}
	if (request.method === 'PUT') {
		assertJsonRequest(request, env);
		const body = await readJson<Record<string, unknown> | null>(request);
		if (typeof body?.slug !== 'string') throw new ApiError(400, 'A page link is required.');
		return supabaseRest(env, active, '/rpc/set_page_slug', {
			method: 'POST',
			schema: 'blank',
			body: { p_page_id: pageId, p_slug: body.slug }
		});
	}
	throw new ApiError(405, 'Method not allowed.');
}

export async function resolvePageLink(request: Request, env: Env, context: RequestContext) {
	const url = new URL(request.url);
	const username = url.searchParams.get('username') ?? '';
	const page = url.searchParams.get('page') ?? '';
	const role = url.searchParams.get('role') ?? 'view';
	if (
		!isPublicSlug(username, 32, 3) ||
		!isPublicSlug(page, 64) ||
		(role !== 'view' && role !== 'edit')
	) {
		throw new ApiError(404, 'Page link not found.');
	}
	const session = await getLinkVisitorSession(env, context);
	return linkRest(env, session, '/rpc/resolve_page_link', {
		method: 'POST',
		schema: 'blank',
		body: { p_username_slug: username, p_page_slug: page, p_role: role }
	});
}

export async function getLinkVisitorSession(
	env: Env,
	context: RequestContext
): Promise<StoredSession | null> {
	if (!context.activeSessionId) return null;
	try {
		return await requireActiveSession(env, context);
	} catch (error) {
		if (error instanceof ApiError && [400, 401, 404].includes(error.status)) return null;
		throw error;
	}
}

export function linkRest<T>(
	env: Env,
	session: StoredSession | null,
	path: string,
	options: { method?: string; body?: unknown; prefer?: string; schema?: string }
) {
	return session
		? supabaseRest<T>(env, session, path, options)
		: supabaseRestPublic<T>(env, path, options);
}

export function assertLinkJsonRequest(request: Request, env: Env) {
	assertJsonRequest(request, env);
}

function assertJsonRequest(request: Request, env: Env) {
	if (
		request.headers.has('origin') &&
		!getCorsHeaders(request, env).has('access-control-allow-origin')
	) {
		throw new ApiError(403, 'App origin is not allowed.');
	}
	if (request.method !== 'GET' && request.method !== 'DELETE') {
		const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
		if (contentType !== 'application/json') throw new ApiError(415, 'Expected a JSON request.');
	}
}

export function isPublicSlug(value: string, maxLength: number, minLength = 1) {
	return (
		value.length >= minLength &&
		value.length <= maxLength &&
		/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
	);
}

function decodePageId(value: string) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
		throw new ApiError(400, 'Invalid page id.');
	}
	return value.toLowerCase();
}
