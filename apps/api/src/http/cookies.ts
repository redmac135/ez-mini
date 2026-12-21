import type { Env } from '../types.ts';

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 90;

export function parseCookies(header: string | null) {
	const cookies = new Map<string, string>();
	if (!header) {
		return cookies;
	}

	for (const part of header.split(';')) {
		const [name, ...valueParts] = part.trim().split('=');
		if (!name) {
			continue;
		}
		try {
			cookies.set(name, decodeURIComponent(valueParts.join('=')));
		} catch {
			// A malformed cookie must not prevent unrelated cookies from being read.
		}
	}

	return cookies;
}

export function setCookie(headers: Headers, name: string, value: string, env: Env) {
	const parts = [
		`${name}=${encodeURIComponent(value)}`,
		'Path=/',
		'HttpOnly',
		'SameSite=Lax',
		`Max-Age=${COOKIE_MAX_AGE_SECONDS}`
	];
	appendCookieScope(parts, env);
	headers.append('set-cookie', parts.join('; '));
}

export function clearCookie(headers: Headers, name: string, env: Env) {
	const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
	appendCookieScope(parts, env);
	headers.append('set-cookie', parts.join('; '));
}

function appendCookieScope(parts: string[], env: Env) {
	if (env.COOKIE_DOMAIN) parts.push(`Domain=${env.COOKIE_DOMAIN}`);
	let localHttp = false;
	try {
		const url = new URL(env.API_PUBLIC_URL ?? '');
		localHttp =
			env.ENVIRONMENT !== 'production' &&
			url.protocol === 'http:' &&
			['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
	} catch {
		// Unknown configuration must not weaken the cookie's transport protection.
	}
	if (env.COOKIE_DOMAIN || !localHttp) parts.push('Secure');
}
