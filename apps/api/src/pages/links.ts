import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import { supabaseRest, supabaseRestPublic } from '../supabase/client.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';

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
	const match = PAGE_ROUTE.exec(path)!;
	const pageId = decodePageId(match[1]!);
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
			const key = generateLinkKey();
			const created = await supabaseRest<Record<string, unknown>>(
				env,
				active,
				'/rpc/create_page_link_key',
				{
					method: 'POST',
					schema: 'blank',
					body: {
						p_page_id: pageId,
						p_role: body.role,
						p_label: label,
						p_key_hash: await hashLinkKey(key)
					}
				}
			);
			// The only time the key leaves the Worker: only its hash is stored.
			return { ...created, key };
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
	const username = url.searchParams.get('username') ?? '';
	const page = url.searchParams.get('page') ?? '';
	if (!isPublicSlug(username, 32, 3) || !isPublicSlug(page, 64)) {
		throw new ApiError(404, 'Page link not found.');
	}
	const session = await getLinkVisitorSession(env, context);
	return linkRest(env, session, '/rpc/resolve_page_link', {
		method: 'POST',
		schema: 'blank',
		body: {
			p_username_slug: username,
			p_page_slug: page,
			p_key_hash: await readLinkKeyHash(request)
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

/** 24 random bytes: 192 bits, well past the 128 a guess-proof link needs. */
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
export async function readLinkKeyHash(request: Request) {
	const key = request.headers.get(LINK_KEY_HEADER);
	if (!key || !/^[A-Za-z0-9_-]{22,86}$/.test(key)) return null;
	return hashLinkKey(key);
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
