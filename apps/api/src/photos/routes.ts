import { requireActiveSession } from '../auth/session-store.ts';
import { ApiError } from '../http/errors.ts';
import type { Env, RequestContext } from '../types.ts';

/**
 * Photos for any app's Markdown (`![caption](photo:<id>)`): `PUT /photos/<id>` stores the
 * already-shrunk image in R2, `GET /photos/<id>` reads it back. Ids are made on the device so
 * a photo works offline before it uploads. Each account's photos sit under its own key prefix,
 * so one account can never read or overwrite another's, even with a guessed id.
 */
export const PHOTO_ID_PATTERN = /^[a-z0-9]{20}$/;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const PHOTO_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PHOTO_PATH = /^\/photos\/([^/]+)$/;

export function isPhotoPath(path: string) {
	return PHOTO_PATH.test(path);
}

export function photoKey(userId: string, photoId: string) {
	return `u/${userId}/${photoId}`;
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
	const photoId = PHOTO_PATH.exec(path)?.[1] ?? '';
	if (!PHOTO_ID_PATTERN.test(photoId)) throw new ApiError(400, 'Invalid photo id.');
	const active = await requireActiveSession(env, context);
	const bucket = env.PHOTOS;
	if (!bucket) throw new ApiError(503, 'Photo storage is not set up.');
	const key = photoKey(active.userId, photoId);

	if (request.method === 'GET') {
		const object = await bucket.get(key);
		if (!object) throw new ApiError(404, 'Photo not found.');
		const responseHeaders = new Headers(headers);
		responseHeaders.set('content-type', object.httpMetadata?.contentType ?? 'image/jpeg');
		// The id never points at other bytes, so a browser may keep it; `private` keeps it off shared caches.
		responseHeaders.set('cache-control', 'private, max-age=31536000, immutable');
		responseHeaders.set('content-length', String(object.size));
		return new Response(object.body, { headers: responseHeaders });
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
		return photoResponse(photoId, bytes.byteLength, contentType, headers, 201);
	}

	throw new ApiError(405, 'Method not allowed.');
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
