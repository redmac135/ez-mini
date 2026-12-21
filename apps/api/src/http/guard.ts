import { getCorsHeaders } from './cors.ts';
import { ApiError } from './errors.ts';
import type { Env } from '../types.ts';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Runs before the request context exists, because creating the context can mint a device
 * session. Cookies are the only credential, so a cross-site form post is the attack to stop:
 * a foreign Origin is refused, and so is any body that is not JSON (a form post cannot send
 * JSON without a preflight). Placing it in the router covers routes added later.
 */
export function assertStateChangingRequestAllowed(
	request: Request,
	env: Env,
	/** A photo upload, whose body is the image; its Origin is still checked. */
	allowImageBody = false
) {
	if (!STATE_CHANGING.has(request.method)) return;

	if (request.headers.has('origin')) {
		if (!getCorsHeaders(request, env).has('access-control-allow-origin')) {
			throw new ApiError(403, 'App origin is not allowed.');
		}
	} else {
		// Browsers always send Origin on cross-site posts; a request without one is only
		// trusted when the browser says it did not come from another site.
		const site = request.headers.get('sec-fetch-site');
		if (site && site !== 'same-origin' && site !== 'none') {
			throw new ApiError(403, 'App origin is not allowed.');
		}
	}

	if (hasBody(request) && !allowImageBody) {
		const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
		if (contentType !== 'application/json') throw new ApiError(415, 'Expected a JSON request.');
	}
}

function hasBody(request: Request) {
	return request.body !== null && request.headers.get('content-length') !== '0';
}
