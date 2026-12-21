import { API_RESPONSE_HEADERS, CLIENT_REQUEST_HEADERS } from '@ez/version';
import type { Env } from '../types.ts';

// Browsers cache a preflight for at most two hours; the version headers make most requests preflighted.
const PREFLIGHT_MAX_AGE_SECONDS = 7200;

export const API_PREFIX = '/v1';

export function stripApiPrefix(pathname: string) {
	return pathname.startsWith(API_PREFIX) ? pathname.slice(API_PREFIX.length) || '/' : pathname;
}

export function getCorsHeaders(request: Request, env: Env) {
	const headers = new Headers();
	const origin = request.headers.get('origin');
	const allowedOrigins = new Set(
		(env.CORS_ORIGINS ?? '')
			.split(',')
			.map((entry) => entry.trim())
			.filter(Boolean)
	);
	if (origin && allowedOrigins.has(origin)) {
		headers.set('access-control-allow-origin', origin);
		headers.set('access-control-allow-credentials', 'true');
		headers.set('vary', 'Origin');
	}
	headers.set('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
	headers.set(
		'access-control-allow-headers',
		[
			'content-type',
			'x-ez-author-label',
			'x-ez-link-key',
			'x-ez-session',
			...CLIENT_REQUEST_HEADERS
		].join(',')
	);
	headers.set('access-control-expose-headers', [...API_RESPONSE_HEADERS, 'retry-after'].join(','));
	headers.set('access-control-max-age', String(PREFLIGHT_MAX_AGE_SECONDS));
	return headers;
}
