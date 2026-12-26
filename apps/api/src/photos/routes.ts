import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import { supabaseRest } from '../supabase/client.ts';
import { loadPageAccess } from '../pages/access.ts';
import { getLinkVisitorSession, readLinkKeyHash, readVanityRoute } from '../pages/links.ts';
import type { Env, RequestContext, StoredSession } from '../types.ts';

/**
 * Photos for any app's Markdown (`![caption](photo:<id>)`): `PUT /photos/<id>` stores the
 * already-shrunk image in R2, `GET /photos/<id>` reads it back. Ids are made on the device so
 * a photo works offline before it uploads. Each account's photos sit under its own key prefix,
 * so one account can never read or overwrite another's, even with a guessed id.
 *
 * A Blank page's photos all belong to the page's owner, whoever added them. The people it is
 * shared with use `/pages/<page>/photos/<id>`, and visitors with a link `/links/<page>/photos/<id>`:
 * whoever may read the page may read the photos its text shows, and whoever may edit it may add
 * one. They never remove one; the owner may still use it elsewhere.
 *
 * `DELETE /photos/<id>` moves a photo to the bin (`trash/u/<userId>/<id>`). A lifecycle rule on
 * the bucket erases the bin after 30 days; until then a read or upload of the same id quietly
 * puts it back, so undo and a restored entry still find their photo.
 */
export const PHOTO_ID_PATTERN = /^[a-z0-9]{20}$/;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const PHOTO_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PHOTO_PATH = /^(?:\/(pages|links)\/([^/]+))?\/photos\/([^/]+)$/;
const PHOTO_SCHEME = 'photo:';
const PAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isPhotoPath(path: string) {
	return PHOTO_PATH.test(path);
}

export function photoKey(userId: string, photoId: string) {
	return `u/${userId}/${photoId}`;
}

/** Where a removed photo waits; the bucket's lifecycle rule erases this prefix after 30 days. */
export const TRASH_PREFIX = 'trash/';

export function trashKey(userId: string, photoId: string) {
	return `${TRASH_PREFIX}${photoKey(userId, photoId)}`;
}

/** The content type a photo upload may carry; the router lets only these past its JSON check. */
export function isPhotoUpload(request: Request, path: string) {
	if (request.method !== 'PUT' || !isPhotoPath(path)) return false;
	const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
	return PHOTO_CONTENT_TYPES.has(type);
}

export async function handlePhoto(
	request: Request,
	env: Env,
	context: RequestContext,
	path: string,
	headers: Headers
): Promise<Response> {
	const [, via, pageId, photoId = ''] = PHOTO_PATH.exec(path) ?? [];
	if (!PHOTO_ID_PATTERN.test(photoId)) throw new ApiError(400, 'Invalid photo id.');
	const active = via === 'links' ? null : await requireActiveSession(env, context);
	const bucket = env.PHOTOS;
	if (!bucket) throw new ApiError(503, 'Photo storage is not set up.');
	const holder = via
		? await pagePhotoHolder(request, env, context, active, pageId!, photoId)
		: active!.userId;
	const key = photoKey(holder, photoId);
	const binned = trashKey(holder, photoId);
	// The app keeps a page's photo itself; the browser's copy would outlive access to the page.
	const cacheControl = via ? 'private, no-store' : 'private, max-age=31536000, immutable';

	if (request.method === 'GET') {
		const object = await bucket.get(key);
		if (object) {
			return imageResponse(
				object.body,
				object.size,
				object.httpMetadata?.contentType,
				headers,
				cacheControl
			);
		}
		// Still referenced somewhere after all (undo, a restored entry): take it back out of the bin.
		const trashed = await bucket.get(binned);
		if (!trashed) throw new ApiError(404, 'Photo not found.');
		const bytes = await trashed.arrayBuffer();
		const contentType = trashed.httpMetadata?.contentType ?? 'image/jpeg';
		await bucket.put(key, bytes, { httpMetadata: { contentType } });
		await bucket.delete(binned);
		return imageResponse(bytes, bytes.byteLength, contentType, headers, cacheControl);
	}

	if (request.method === 'DELETE' && active && !via) {
		const object = await bucket.get(key);
		if (!object) return json({ id: photoId, trashed: false }, headers);
		if (await journeyStillUses(env, active, photoId)) {
			return json({ id: photoId, trashed: false, inUse: true }, headers);
		}
		const bytes = await object.arrayBuffer();
		await bucket.put(binned, bytes, {
			httpMetadata: object.httpMetadata,
			customMetadata: { trashedAt: new Date().toISOString() }
		});
		await bucket.delete(key);
		return json({ id: photoId, trashed: true }, headers);
	}

	if (request.method === 'PUT') {
		const contentType =
			request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
		if (!PHOTO_CONTENT_TYPES.has(contentType)) {
			throw new ApiError(415, 'Photos must be JPEG, PNG or WebP.');
		}
		const declared = Number(request.headers.get('content-length') ?? 'NaN');
		if (Number.isFinite(declared) && declared > MAX_PHOTO_BYTES) {
			throw new ApiError(413, 'Photo is too large.');
		}
		const existing = await bucket.head(key);
		if (existing) return photoResponse(photoId, existing.size, contentType, headers);
		const bytes = await request.arrayBuffer();
		if (bytes.byteLength === 0) throw new ApiError(400, 'Photo is empty.');
		if (bytes.byteLength > MAX_PHOTO_BYTES) throw new ApiError(413, 'Photo is too large.');
		if (!hasImageSignature(new Uint8Array(bytes), contentType)) {
			throw new ApiError(415, 'Photo bytes do not match its type.');
		}
		await bucket.put(key, bytes, { httpMetadata: { contentType } });
		await bucket.delete(binned);
		return photoResponse(photoId, bytes.byteLength, contentType, headers, 201);
	}

	throw new ApiError(405, 'Method not allowed.');
}

/** Whose storage holds a page's photos: its owner's, once the caller may read or add this one. */
async function pagePhotoHolder(
	request: Request,
	env: Env,
	context: RequestContext,
	active: StoredSession | null,
	page: string,
	photoId: string
) {
	const id = page.toLowerCase();
	if (!PAGE_ID_PATTERN.test(id)) throw new ApiError(400, 'Invalid page id.');
	const link = active
		? undefined
		: {
				route: readVanityRoute(new URL(request.url).searchParams),
				keyHash: await readLinkKeyHash(request)
			};
	const session = active ?? (await getLinkVisitorSession(env, context));
	const access = await loadPageAccess(env, session, { id, link, photoId });
	if (request.method === 'PUT') {
		if (access.role === 'view') throw new ApiError(403, 'This page is shared view only.');
	} else if (!access.showsPhoto) throw new ApiError(404, 'Photo not found.');
	return access.ownerId;
}

function imageResponse(
	body: BodyInit | null,
	size: number,
	contentType: string | undefined,
	headers: Headers,
	cacheControl: string
) {
	const responseHeaders = new Headers(headers);
	responseHeaders.set('content-type', contentType ?? 'image/jpeg');
	// The id never points at other bytes, so a browser may keep it; `private` keeps it off shared caches.
	responseHeaders.set('cache-control', cacheControl);
	responseHeaders.set('content-length', String(size));
	return new Response(body, { headers: responseHeaders });
}

function json(body: unknown, headers: Headers) {
	return new Response(JSON.stringify(body), { headers });
}

/**
 * A device asks to bin a photo once its own text no longer shows it. Another journey entry may
 * still hold the same line (copied, or edited on another device), so the server looks too.
 */
async function journeyStillUses(
	env: Env,
	active: Awaited<ReturnType<typeof requireActiveSession>>,
	photoId: string
) {
	const rows = await supabaseRest<Array<{ id: string }>>(
		env,
		active,
		`/entries?select=id&deleted_at=is.null&text=like.*${PHOTO_SCHEME}${photoId}*&limit=1`,
		{ schema: 'journey' }
	);
	return rows.length > 0;
}

function photoResponse(
	id: string,
	size: number,
	contentType: string,
	headers: Headers,
	status = 200
) {
	return new Response(JSON.stringify({ id, size, contentType }), { status, headers });
}

/** Checks the first bytes, so a script or page can't be stored and served under an image type. */
export function hasImageSignature(bytes: Uint8Array, contentType: string) {
	if (contentType === 'image/jpeg')
		return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
	if (contentType === 'image/png') {
		return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
			(value, index) => bytes[index] === value
		);
	}
	if (contentType === 'image/webp') {
		const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
		return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
	}
	return false;
}
