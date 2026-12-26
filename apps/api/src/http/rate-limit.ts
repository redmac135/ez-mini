import { ApiError } from './errors.ts';
import type { Env } from '../types.ts';

export class RequestRateLimitError extends ApiError {
	constructor() {
		super(429, 'Too many requests. Wait a moment and try again.');
	}
}

function clientAddress(request: Request, env: Env) {
	const address = request.headers.get('cf-connecting-ip')?.trim();
	if (address) return address;
	if (env.ENVIRONMENT === 'development') return 'local-development';
	throw new ApiError(503, 'Request limiting is unavailable. Please try again.');
}

async function checkLimit(limiter: RateLimit | undefined, key: string, env: Env) {
	if (!limiter) {
		if (env.ENVIRONMENT === 'production') {
			throw new ApiError(503, 'Request limiting is unavailable. Please try again.');
		}
		return;
	}
	const result = await limiter.limit({ key });
	if (!result.success) throw new RequestRateLimitError();
}

export async function limitRequest(request: Request, env: Env, path: string) {
	if (!env.DEVICE_REQUEST_LIMIT && env.ENVIRONMENT !== 'production') return;
	const address = clientAddress(request, env);
	await checkLimit(env.DEVICE_REQUEST_LIMIT, `device:${address}`, env);
	if (request.method === 'POST' && path === '/auth/login') {
		await checkLimit(env.LOGIN_REQUEST_LIMIT, `login:${address}`, env);
	}
	if (
		(request.method === 'POST' && /^\/links\/[^/]+\/doc$/.test(path)) ||
		(request.method === 'PUT' && /^\/links\/[^/]+\/photos\/[^/]+$/.test(path))
	) {
		await checkLimit(env.LINK_WRITE_LIMIT, `write:${address}`, env);
	}
}

export async function limitLoginEmail(email: string, env: Env) {
	if (!env.LOGIN_EMAIL_LIMIT && env.ENVIRONMENT !== 'production') return;
	const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
	const digest = Array.from(new Uint8Array(bytes), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
	await checkLimit(env.LOGIN_EMAIL_LIMIT, `email:${digest}`, env);
}
