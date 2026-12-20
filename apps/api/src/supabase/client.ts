import { ApiError, UpstreamError } from '../http/errors.ts';
import type { Env, StoredSession } from '../types.ts';

export async function supabaseAuth<T = unknown>(
	env: Env,
	path: string,
	options: { method: string; body?: unknown; accessToken?: string }
): Promise<T> {
	const response = await fetchSupabase(`${supabaseBaseUrl(env)}/auth/v1${path}`, {
		method: options.method,
		headers: {
			apikey: env.SUPABASE_PUBLISHABLE_KEY,
			authorization: options.accessToken
				? `Bearer ${options.accessToken}`
				: `Bearer ${env.SUPABASE_PUBLISHABLE_KEY}`,
			'content-type': 'application/json'
		},
		body: options.body ? JSON.stringify(options.body) : undefined
	});

	return readSupabaseResponse<T>(response, path);
}

export async function supabaseRest<T>(
	env: Env,
	session: StoredSession,
	path: string,
	options: { method?: string; body?: unknown; prefer?: string; schema?: string } = {}
): Promise<T> {
	return supabaseRestWithToken(env, session.supabaseAccessToken, path, options);
}

/** Supabase REST access using only the publishable key, for RPCs explicitly granted to anon. */
export async function supabaseRestPublic<T>(
	env: Env,
	path: string,
	options: { method?: string; body?: unknown; prefer?: string; schema?: string } = {}
): Promise<T> {
	return supabaseRestWithToken(env, env.SUPABASE_PUBLISHABLE_KEY, path, options);
}

async function supabaseRestWithToken<T>(
	env: Env,
	accessToken: string,
	path: string,
	options: { method?: string; body?: unknown; prefer?: string; schema?: string } = {}
): Promise<T> {
	const headers: Record<string, string> = {
		apikey: env.SUPABASE_PUBLISHABLE_KEY,
		authorization: `Bearer ${accessToken}`,
		accept: 'application/json'
	};
	if (options.body !== undefined) {
		headers['content-type'] = 'application/json';
	}
	if (options.prefer) {
		headers.prefer = options.prefer;
	}
	if (options.schema) {
		headers['accept-profile'] = options.schema;
		if (options.body !== undefined || (options.method && options.method !== 'GET')) {
			headers['content-profile'] = options.schema;
		}
	}

	const response = await fetchSupabase(`${supabaseBaseUrl(env)}/rest/v1${path}`, {
		method: options.method ?? 'GET',
		headers,
		body: options.body !== undefined ? JSON.stringify(options.body) : undefined
	});

	return readSupabaseResponse<T>(response, path);
}

async function readSupabaseResponse<T>(response: Response, path: string): Promise<T> {
	const text = await response.text();
	let body: unknown = null;
	if (text) {
		try {
			body = JSON.parse(text) as unknown;
		} catch {
			if (response.ok) {
				throw new ApiError(502, `Supabase returned an invalid response (HTTP ${response.status}).`);
			}
		}
	}

	if (!response.ok) {
		const message = readSupabaseError(body) ?? readSupabaseTextError(text, response);
		const status = response.status >= 500 ? 502 : response.status;
		throw new UpstreamError(status, message, publicSupabaseError(response, path, message, body));
	}

	return body as T;
}

async function fetchSupabase(input: string, init: RequestInit) {
	try {
		return await fetch(input, init);
	} catch {
		throw new ApiError(500, 'Supabase network unavailable.');
	}
}

function publicSupabaseError(response: Response, path: string, message: string, body: unknown) {
	const cloudflareCode = response.headers.get('cf-error-type')?.match(/\b\d{4}\b/)?.[0];
	if (response.status >= 500) {
		if (cloudflareCode) {
			return `Supabase request failed with Cloudflare error ${cloudflareCode} (HTTP ${response.status}).`;
		}
		return 'The service is temporarily unavailable. Please try again.';
	}
	const code = body && typeof body === 'object' ? (body as Record<string, unknown>).code : null;
	if ([400, 403, 422].includes(response.status)) {
		if (
			path === '/verify' &&
			(code === 'otp_expired' || message === 'Token has expired or is invalid')
		) {
			return 'This sign-in code is invalid or has expired. Request a new code and try again.';
		}
		if (
			(path === '/otp' || path === '/verify' || path === '/user' || path.startsWith('/user?')) &&
			(code === 'email_address_invalid' || (path === '/otp' && code === 'validation_failed'))
		) {
			return 'Enter a valid email address.';
		}
		if ((path === '/user' || path.startsWith('/user?')) && code === 'weak_password') {
			return 'The password does not meet the security requirements.';
		}
	}
	if (
		response.status === 422 &&
		(path === '/user' || path.startsWith('/user?')) &&
		message === 'Email address already in use'
	) {
		return 'Email address already in use';
	}
	if (response.status === 404 && message === 'page not found') return 'page not found';
	if (response.status === 403 && message === 'page is shared view only')
		return 'page is shared view only';
	if (response.status === 429 && path === '/rpc/lookup_share_recipient') {
		return 'Too many account checks. Wait a moment and try again.';
	}
	if (response.status === 429) return 'Too many requests. Wait a moment and try again.';
	if (response.status === 401) return 'Your session has expired. Please sign in again.';
	if (response.status === 403) return 'You do not have permission to do that.';
	if (response.status === 404) return 'The requested item was not found.';
	return 'The request could not be completed. Check your information and try again.';
}

function supabaseBaseUrl(env: Env) {
	return env.SUPABASE_URL.replace(/\/+$/, '');
}

function readSupabaseError(body: unknown) {
	if (!body || typeof body !== 'object') {
		return null;
	}

	for (const key of ['msg', 'message', 'error_description', 'error']) {
		const value = (body as Record<string, unknown>)[key];
		if (typeof value === 'string') {
			return value;
		}
	}

	return null;
}

function readSupabaseTextError(text: string, response: Response) {
	const cloudflareCode = response.headers.get('cf-error-type')?.match(/\b\d{4}\b/)?.[0];
	if (cloudflareCode) {
		return `Supabase request failed with Cloudflare error ${cloudflareCode} (HTTP ${response.status}).`;
	}

	const plainText = text
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!plainText) {
		return `Supabase request failed (HTTP ${response.status}).`;
	}

	return `Supabase request failed (HTTP ${response.status}): ${plainText.slice(0, 200)}`;
}
