import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { supabaseRest, supabaseRestPublic } from '../supabase/client.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';
import { notifyLiveRoom } from './live.ts';

const PAGE_ROUTE = /^\/pages\/([^/]+)\/(links(?:\/(public|[0-9a-f-]{36}))?|slug)$/;

/** Visitors send an unlisted link's key here, never in a URL, so no log or referrer sees it. */
export const LINK_KEY_HEADER = 'x-ez-link-key';
const MAX_LABEL_LENGTH = 48;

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
	const pageId = decodePageId(PAGE_ROUTE.exec(path)![1]!);
	const result = await changePageLinks(request, env, context, path, pageId);
	// People editing by link reconnect and are checked again, so a revoked link stops at once. A
	// new link takes nothing from anyone.
	if (request.method !== 'GET' && request.method !== 'POST') {
		await notifyLiveRoom(env, pageId, { type: 'reauthorize', scope: 'shared' });
	}
	return result;
}

async function changePageLinks(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string,
	pageId: string
) {
	const match = PAGE_ROUTE.exec(path)!;
	const action = match[2]!;
	const active = await requireActiveSession(env, context);

	if (action === 'links' || match[3]) {
		const target = match[3];
		if (request.method === 'GET' && action === 'links') {
			return supabaseRest(env, active, '/rpc/list_page_links', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId }
			});
		}
		if (request.method === 'PUT' && target === 'public') {
			const body = await readJson<Record<string, unknown> | null>(request);
			if (body?.level !== 'private' && body?.level !== 'view' && body?.level !== 'edit')
				throw new ApiError(400, 'Invalid public access level.');
			return supabaseRest(env, active, '/rpc/set_page_public_level', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId, p_level: body.level }
			});
		}
		if (request.method === 'POST' && action === 'links') {
			const body = await readJson<Record<string, unknown> | null>(request);
			if (body?.role !== 'view' && body?.role !== 'edit')
				throw new ApiError(400, 'Invalid link access level.');
			const label = body.label === undefined ? '' : body.label;
			if (typeof label !== 'string' || label.trim().length > MAX_LABEL_LENGTH)
				throw new ApiError(400, 'A link label is at most 48 characters.');
			return supabaseRest(env, active, '/rpc/create_page_link_key', {
				method: 'POST',
				schema: 'blank',
				body: {
					p_page_id: pageId,
					p_role: body.role,
					p_label: label,
					p_key: generateLinkKey()
				}
			});
		}
		if (request.method === 'PATCH' && target && target !== 'public') {
			const body = await readJson<Record<string, unknown> | null>(request);
			if (body?.role !== 'view' && body?.role !== 'edit')
				throw new ApiError(400, 'Invalid link access level.');
			return supabaseRest(env, active, '/rpc/set_page_link_key_role', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId, p_key_id: target, p_role: body.role }
			});
		}
		if (request.method === 'DELETE' && target && target !== 'public') {
			return supabaseRest(env, active, '/rpc/revoke_page_link_key', {
				method: 'POST',
				schema: 'blank',
				body: { p_page_id: pageId, p_key_id: target }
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
	const route = readVanityRoute(url.searchParams);
	const keyHash = await readLinkKeyHash(request);
	if (!route && !keyHash) throw new ApiError(404, 'Page link not found.');
	const session = await getLinkVisitorSession(env, context);
	return linkRest(env, session, '/rpc/resolve_page_link', {
		method: 'POST',
		schema: 'blank',
		body: {
			p_username_slug: route?.username ?? null,
			p_page_slug: route?.page ?? null,
			p_key_hash: keyHash
		}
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

/** The unlisted link's secret: 24 random bytes: 192 bits, well past the 128 a guess-proof link needs. */
export function generateLinkKey() {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '');
}

export async function hashLinkKey(key: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The hash of the visitor's key, or null when none was sent. A malformed or short key is
 * treated as no key, so it gets the same answer as a wrong one.
 */
export async function readLinkKeyHash(
	request: Request,
	key = request.headers.get(LINK_KEY_HEADER)
) {
	if (!key || !/^[A-Za-z0-9_-]{22,86}$/.test(key)) return null;
	return hashLinkKey(key);
}

/**
 * The account and page names of a public URL, or null for an unlisted link, which names neither.
 * Sending only one of them is a malformed request, answered like a missing page.
 */
export function readVanityRoute(params: URLSearchParams) {
	const username = params.get('username');
	const page = params.get('page');
	if (username === null && page === null) return null;
	if (!username || !page || !isPublicSlug(username, 32, 3) || !isPublicSlug(page, 64)) {
		throw new ApiError(404, 'Page link not found.');
	}
	return { username, page };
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
