import type { OAuthProvider } from './providers.ts';

export interface AuthSessionSummary {
	sessionId: string;
	userId: string;
	email: string | null;
	username: string;
	displayName?: string;
	createdAt: number;
	lastUsedAt: number;
	active: boolean;
}

export interface AuthSessionResponse {
	activeSession: AuthSessionSummary | null;
	sessions: AuthSessionSummary[];
	alreadySignedIn?: boolean;
}

export {
	AUTH_SESSION_CACHE_KEY,
	clearCachedAuthSessionForUser,
	normalizeCachedAuthSession,
	readCachedAuthSession,
	writeCachedAuthSession,
	type AuthSessionCacheStorage
} from './session-cache.ts';

export {
	OAUTH_PROVIDERS,
	OAUTH_PROVIDER_IDS,
	getAuthProviderLabel,
	isOAuthProvider,
	type OAuthProvider
} from './providers.ts';

export interface AuthIdentity {
	id: string;
	provider: string;
	displayName: string | null;
	email: string | null;
	createdAt: string | null;
}

export interface AuthClientOptions {
	apiUrl: string;
	fetch?: typeof fetch;
	/** Headers sent with every API request, such as the app's version headers. */
	headers?: Record<string, string>;
	/** Enables the Blank-only public username endpoints. */
	publicUsername?: boolean;
}

export class AuthApiError extends Error {
	readonly status: number;
	readonly body: unknown;

	constructor(status: number, message: string, body: unknown = null) {
		super(message);
		this.name = 'AuthApiError';
		this.status = status;
		this.body = body;
	}
}

export interface AuthClient {
	login(email: string): Promise<{ sent: true }>;
	verify(email: string, token: string): Promise<AuthSessionResponse>;
	getSession(options?: { signal?: AbortSignal }): Promise<AuthSessionResponse>;
	getAccounts(options?: { signal?: AbortSignal }): Promise<AuthSessionResponse>;
	switchSession(sessionId: string): Promise<AuthSessionResponse>;
	useAnonymous(): Promise<AuthSessionResponse>;
	logout(options?: { all?: boolean; sessionId?: string }): Promise<AuthSessionResponse>;
	getOAuthStartUrl?(provider: OAuthProvider, returnTo: string): string;
	beginOAuthLink?(provider: OAuthProvider, returnTo: string): Promise<{ authorizationUrl: string }>;
	getIdentities?(): Promise<{ identities: AuthIdentity[] }>;
	beginEmailChange?(email: string, returnTo: string): Promise<{ sent: true }>;
	getProfile?(): Promise<{ displayName: string; customDisplayName: string | null }>;
	updateProfile?(displayName: string): Promise<{
		displayName: string;
		customDisplayName: string | null;
	}>;
	getUsername?(): Promise<{ username: string | null; usernameSlug: string | null }>;
	updateUsername?(username: string): Promise<{ username: string; usernameSlug: string }>;
	unlinkIdentity?(identityId: string): Promise<{ identities: AuthIdentity[] }>;
	authFetch(input: string, init?: RequestInit): Promise<Response>;
	getBroadcastRelayUrl(): string;
}

let defaultClient: AuthClient | null = null;

export function createAuthClient(options: AuthClientOptions): AuthClient {
	const apiUrl = normalizeApiUrl(options.apiUrl);
	const fetcher = options.fetch ?? fetch;

	async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
		const response = await authFetch(path, {
			...init,
			headers: {
				...(init.body ? { 'content-type': 'application/json' } : {}),
				...init.headers
			}
		});

		const text = await response.text();
		let body: unknown = null;
		if (text) {
			try {
				body = JSON.parse(text) as unknown;
			} catch {
				if (response.ok) {
					throw new AuthApiError(502, 'The server returned an invalid response.', text);
				}
				body = text;
			}
		}
		if (!response.ok) {
			throw createApiError(response.status, body);
		}

		return body as T;
	}

	async function authFetch(input: string, init: RequestInit = {}) {
		const url = input.startsWith('http') ? input : `${apiUrl}${input}`;
		return fetcher(url, {
			...init,
			credentials: 'include',
			headers: withDefaultHeaders(init.headers, init.body)
		});
	}

	function withDefaultHeaders(headers: HeadersInit | undefined, body: RequestInit['body']) {
		const merged = new Headers(headers);
		// Every API body is JSON. A string body sent without a type goes out as text/plain,
		// which the API refuses with 415, so callers that pass JSON.stringify(...) are covered.
		if (typeof body === 'string' && !merged.has('content-type')) {
			merged.set('content-type', 'application/json');
		}
		for (const [name, value] of Object.entries(options.headers ?? {})) {
			if (!merged.has(name)) merged.set(name, value);
		}
		return merged;
	}

	return {
		login(email: string) {
			return request('/auth/login', {
				method: 'POST',
				body: JSON.stringify({ email })
			});
		},
		verify(email: string, token: string) {
			return request('/auth/verify', {
				method: 'POST',
				body: JSON.stringify({ email, token })
			});
		},
		getSession(options = {}) {
			return request('/auth/session', { signal: options.signal });
		},
		getAccounts(options = {}) {
			return request('/auth/accounts', { signal: options.signal });
		},
		switchSession(sessionId: string) {
			return request('/auth/switch', {
				method: 'POST',
				body: JSON.stringify({ sessionId })
			});
		},
		useAnonymous() {
			return request('/auth/anonymous', { method: 'POST' });
		},
		logout(options = {}) {
			const params = new URLSearchParams();
			if (options.all) {
				params.set('all', 'true');
			}
			const path = `/auth/logout${params.size > 0 ? `?${params}` : ''}`;
			return request(path, {
				method: 'POST',
				body: options.sessionId ? JSON.stringify({ sessionId: options.sessionId }) : undefined
			});
		},
		getOAuthStartUrl(provider, returnTo) {
			const url = new URL(`${apiUrl}/auth/oauth/start`);
			url.searchParams.set('provider', provider);
			url.searchParams.set('return_to', returnTo);
			return url.toString();
		},
		async beginOAuthLink(provider, returnTo) {
			return request('/auth/oauth/link', {
				method: 'POST',
				body: JSON.stringify({ provider, returnTo })
			});
		},
		getIdentities() {
			return request('/auth/identities');
		},
		beginEmailChange(email, returnTo) {
			return request('/auth/email/change', {
				method: 'POST',
				body: JSON.stringify({ email, returnTo })
			});
		},
		getProfile() {
			return request('/auth/profile');
		},
		updateProfile(displayName: string) {
			return request('/auth/profile', {
				method: 'PUT',
				body: JSON.stringify({ displayName })
			});
		},
		...(options.publicUsername && {
			getUsername() {
				return request('/auth/username');
			},
			updateUsername(username: string) {
				return request('/auth/username', {
					method: 'PUT',
					body: JSON.stringify({ username })
				});
			}
		}),
		unlinkIdentity(identityId) {
			return request(`/auth/identities/${encodeURIComponent(identityId)}`, { method: 'DELETE' });
		},
		getBroadcastRelayUrl() {
			return `${apiUrl}/auth/broadcast-frame`;
		},
		authFetch
	};
}

export function configureAuth(options: AuthClientOptions): AuthClient {
	defaultClient = createAuthClient(options);
	return defaultClient;
}

export function login(email: string) {
	return getDefaultClient().login(email);
}

export function verify(email: string, token: string) {
	return getDefaultClient().verify(email, token);
}

export function getSession() {
	return getDefaultClient().getSession();
}

export function switchSession(sessionId: string) {
	return getDefaultClient().switchSession(sessionId);
}

export function logout(options?: { all?: boolean; sessionId?: string }) {
	return getDefaultClient().logout(options);
}

export function authFetch(input: string, init?: RequestInit) {
	return getDefaultClient().authFetch(input, init);
}

export function getBroadcastRelayUrl() {
	return getDefaultClient().getBroadcastRelayUrl();
}

export function createApiError(status: number, body: unknown = null) {
	return new AuthApiError(status, readErrorMessage(body) ?? `Request failed with ${status}`, body);
}

export function isUnauthorizedError(error: unknown) {
	if (error instanceof AuthApiError) {
		return error.status === 401;
	}

	if (!(error instanceof Error)) {
		return false;
	}

	return /no active session|session not found|request failed with 401/i.test(error.message);
}

function getDefaultClient() {
	if (!defaultClient) {
		throw new Error('Auth client is not configured. Call configureAuth({ apiUrl }) first.');
	}

	return defaultClient;
}

function normalizeApiUrl(apiUrl: string) {
	const trimmed = apiUrl.trim();
	if (!trimmed) {
		throw new Error('apiUrl is required.');
	}

	return trimmed.replace(/\/+$/, '');
}

function readErrorMessage(body: unknown) {
	if (typeof body === 'string') {
		const text = body.replace(/\s+/g, ' ').trim();
		return text ? text.slice(0, 200) : null;
	}

	if (body && typeof body === 'object' && 'error' in body) {
		const error = (body as { error?: unknown }).error;
		return typeof error === 'string' ? error : null;
	}

	if (body && typeof body === 'object' && 'message' in body) {
		const message = (body as { message?: unknown }).message;
		return typeof message === 'string' ? message : null;
	}

	return null;
}
