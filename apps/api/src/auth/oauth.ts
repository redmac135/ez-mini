import { isOAuthProvider, type OAuthProvider } from '@ez/auth/providers';
import { ApiError } from '../http/errors.ts';
import { readJson } from '../http/json.ts';
import type {
	Env,
	OAuthFlow,
	RequestContext,
	StoredSession,
	SupabaseIdentity,
	SupabaseSessionResponse
} from '../types.ts';
import { supabaseAuth } from '../supabase/client.ts';
import { getInitialUsername, persistInitialDisplayName } from './profile.ts';
import {
	activateSession,
	getDeviceUserSessionId,
	getOwnedSession,
	listDeviceSessions,
	putSession,
	refreshStoredSession
} from './session-store.ts';

const OAUTH_FLOW_TTL_SECONDS = 10 * 60;
const OAUTH_FLOW_RECOVERY_TTL_SECONDS = 30 * 60;
/** Scopes asked of each provider on top of Supabase's defaults. */
const OAUTH_PROVIDER_SCOPES: Record<OAuthProvider, string> = {
	google: 'email profile',
	github: 'read:user user:email',
	azure: 'email'
};

interface OAuthFlowRecovery {
	flowId: string;
	deviceId: string;
	intent: OAuthFlow['intent'];
	returnTo: string;
	sessionId: string | null;
	expiresAt: number;
}

export async function startOAuth(
	request: Request,
	env: Env,
	context: RequestContext,
	headers: Headers,
	intent: 'sign-in' | 'link'
) {
	const url = new URL(request.url);
	const body =
		intent === 'link' ? await readJson<{ provider?: unknown; returnTo?: unknown }>(request) : null;
	const provider =
		intent === 'link'
			? typeof body?.provider === 'string'
				? body.provider
				: ''
			: (url.searchParams.get('provider') ?? '');
	if (!isOAuthProvider(provider)) throw new ApiError(400, 'Unsupported sign-in provider.');
	const returnTo = validateReturnTo(
		intent === 'link'
			? typeof body?.returnTo === 'string'
				? body.returnTo
				: null
			: url.searchParams.get('return_to'),
		env
	);
	let session: StoredSession | null = null;
	if (intent === 'link') {
		session = await getOwnedSession(env, context.deviceId, context.activeSessionId ?? '');
		session = await refreshStoredSession(env, session);
	}

	const verifier = randomBase64Url(32);
	const challenge = await createCodeChallenge(verifier);
	const flow: OAuthFlow = {
		flowId: crypto.randomUUID(),
		deviceId: context.deviceId,
		provider,
		intent,
		codeVerifier: verifier,
		returnTo,
		sessionId: session?.sessionId ?? null,
		createdAt: Date.now()
	};
	await env.SESSIONS.put(oauthFlowKey(flow.flowId), JSON.stringify(flow), {
		expirationTtl: OAUTH_FLOW_TTL_SECONDS
	});
	await env.SESSIONS.put(
		oauthFlowRecoveryKey(flow.flowId),
		JSON.stringify({
			flowId: flow.flowId,
			deviceId: flow.deviceId,
			intent: flow.intent,
			returnTo: flow.returnTo,
			sessionId: flow.sessionId,
			expiresAt: Date.now() + OAUTH_FLOW_RECOVERY_TTL_SECONDS * 1000
		} satisfies OAuthFlowRecovery),
		{ expirationTtl: OAUTH_FLOW_RECOVERY_TTL_SECONDS }
	);

	const authUrl = new URL(
		`${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/${intent === 'link' ? 'user/identities/authorize' : 'authorize'}`
	);
	authUrl.searchParams.set('provider', flow.provider);
	authUrl.searchParams.set('redirect_to', oauthCallbackUrl(env, flow.flowId));
	authUrl.searchParams.set('code_challenge', challenge);
	authUrl.searchParams.set('code_challenge_method', 's256');
	authUrl.searchParams.set('scopes', OAUTH_PROVIDER_SCOPES[flow.provider]);

	let response: Response;
	try {
		response = await fetch(authUrl, {
			method: 'GET',
			redirect: 'manual',
			headers: {
				apikey: env.SUPABASE_PUBLISHABLE_KEY,
				...(session ? { authorization: `Bearer ${session.supabaseAccessToken}` } : {})
			}
		});
	} catch {
		await env.SESSIONS.delete(oauthFlowKey(flow.flowId));
		if (intent === 'sign-in') {
			return redirectWithResult(headers, returnTo, 'error', 'provider_start_failed');
		}
		throw new ApiError(502, 'Unable to start provider sign-in.');
	}
	if (response.status < 300 || response.status >= 400) {
		await env.SESSIONS.delete(oauthFlowKey(flow.flowId));
		if (intent === 'sign-in') {
			return redirectWithResult(headers, returnTo, 'error', 'provider_start_failed');
		}
		throw new ApiError(response.status >= 500 ? 502 : 400, 'Unable to start provider sign-in.');
	}
	const location = response.headers.get('location');
	if (!location) {
		await env.SESSIONS.delete(oauthFlowKey(flow.flowId));
		if (intent === 'sign-in') {
			return redirectWithResult(headers, returnTo, 'error', 'provider_start_failed');
		}
		throw new ApiError(502, 'Supabase did not return a provider authorization URL.');
	}
	if (intent === 'link') {
		return Response.json({ authorizationUrl: location }, { headers });
	}
	headers.set('location', location);
	return new Response(null, { status: 302, headers });
}

export async function completeOAuth(
	request: Request,
	env: Env,
	context: RequestContext,
	headers: Headers
) {
	const url = new URL(request.url);
	const flowId = url.searchParams.get('flow');
	if (!flowId) throw new ApiError(400, 'OAuth flow is missing.');
	const key = oauthFlowKey(flowId);
	const rawFlow = await env.SESSIONS.get(key, 'json');
	if (
		isOAuthFlow(rawFlow) &&
		rawFlow.deviceId !== context.deviceId &&
		isAppReturn(rawFlow.returnTo)
	) {
		return handBackToApp(url, rawFlow.returnTo, headers);
	}
	await env.SESSIONS.delete(key);
	if (!isOAuthFlow(rawFlow) || rawFlow.flowId !== flowId) {
		const rawRecovery = await env.SESSIONS.get(oauthFlowRecoveryKey(flowId), 'json');
		if (
			isOAuthFlowRecovery(rawRecovery) &&
			rawRecovery.flowId === flowId &&
			(rawRecovery.deviceId === context.deviceId || isAppReturn(rawRecovery.returnTo)) &&
			rawRecovery.expiresAt > Date.now()
		) {
			return redirectWithResult(
				headers,
				rawRecovery.returnTo,
				'error',
				'expired',
				rawRecovery.intent
			);
		}
		return redirectWithResult(headers, defaultReturnTo(env), 'error', 'expired');
	}
	if (rawFlow.deviceId !== context.deviceId) {
		return redirectWithResult(
			headers,
			rawFlow.returnTo,
			'error',
			'session_mismatch',
			rawFlow.intent
		);
	}
	if (rawFlow.intent === 'link' && context.activeSessionId !== rawFlow.sessionId) {
		return redirectWithResult(
			headers,
			rawFlow.returnTo,
			'error',
			'session_changed',
			rawFlow.intent
		);
	}
	const providerError = url.searchParams.get('error');
	if (providerError || !url.searchParams.get('code')) {
		return redirectWithResult(
			headers,
			rawFlow.returnTo,
			'error',
			providerError === 'access_denied' ? 'cancelled' : 'provider',
			rawFlow.intent
		);
	}

	try {
		const authSession = await supabaseAuth<SupabaseSessionResponse>(env, '/token?grant_type=pkce', {
			method: 'POST',
			body: { auth_code: url.searchParams.get('code'), code_verifier: rawFlow.codeVerifier }
		});
		const now = Date.now();
		let alreadySignedIn = false;
		if (rawFlow.intent === 'link') {
			const prior = await getOwnedSession(env, context.deviceId, rawFlow.sessionId ?? '');
			if (authSession.user.id !== prior.userId) {
				return redirectWithResult(
					headers,
					rawFlow.returnTo,
					'error',
					'account_changed',
					rawFlow.intent
				);
			}
			await putSession(env, {
				...prior,
				supabaseAccessToken: authSession.access_token,
				supabaseRefreshToken: authSession.refresh_token,
				expiresAt: authSession.expires_at ?? null,
				displayName: prior.displayName,
				lastUsedAt: now
			});
		} else {
			const displayName = await persistInitialDisplayName(
				env,
				authSession.access_token,
				authSession.user
			);
			const existingSessions = await listDeviceSessions(env, context.deviceId);
			const existing =
				existingSessions.find(
					(entry) =>
						entry.userId === authSession.user.id && entry.sessionId === context.activeSessionId
				) ?? existingSessions.find((entry) => entry.userId === authSession.user.id);
			alreadySignedIn = existing !== undefined;
			const stored: StoredSession = {
				sessionId:
					existing?.sessionId ??
					(await getDeviceUserSessionId(context.deviceId, authSession.user.id)),
				deviceId: context.deviceId,
				userId: authSession.user.id,
				email: authSession.user.email ?? null,
				username: existing?.username ?? getInitialUsername(authSession.user),
				displayName,
				supabaseAccessToken: authSession.access_token,
				supabaseRefreshToken: authSession.refresh_token,
				expiresAt: authSession.expires_at ?? null,
				createdAt: existing?.createdAt ?? now,
				lastUsedAt: now
			};
			await putSession(env, stored);
			activateSession(headers, stored.sessionId, env);
		}
		const reason =
			rawFlow.intent === 'sign-in' && alreadySignedIn ? 'already_signed_in' : rawFlow.intent;
		return redirectWithResult(headers, rawFlow.returnTo, 'success', reason, rawFlow.intent);
	} catch (error) {
		const reason =
			error instanceof ApiError && /identity_already_exists|already linked/i.test(error.message)
				? 'identity_exists'
				: 'exchange_failed';
		return redirectWithResult(headers, rawFlow.returnTo, 'error', reason, rawFlow.intent);
	}
}

/**
 * An installed app shows the provider in the person's own browser, which is another device to the
 * API. The browser only carries the answer back to the app, on the same computer; the app then
 * calls this callback itself and finishes the flow. The code is of no use to anything else that
 * sees it: finishing takes the app's device cookie, and the PKCE verifier never leaves the API.
 */
function handBackToApp(callback: URL, returnTo: string, headers: Headers) {
	const back = new URL(returnTo);
	for (const name of ['flow', 'code', 'error']) {
		const value = callback.searchParams.get(name);
		if (value) back.searchParams.set(name, value);
	}
	headers.set('location', back.toString());
	return new Response(null, { status: 302, headers });
}

/**
 * Where an installed app waits while it signs in (RFC 8252): a port of its own on this computer, or
 * on an iPhone its own scheme, which the system hands only to the app that opened the sign-in.
 */
function isAppReturn(value: string) {
	if (/^ca\.ethanzhao\.(?:blank|connect|journey|repeat):\/[\da-z-]{32,}$/i.test(value)) return true;
	const url = new URL(value);
	return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== '';
}

export async function listOAuthIdentities(env: Env, context: RequestContext) {
	const session = await refreshStoredSession(
		env,
		await getOwnedSession(env, context.deviceId, context.activeSessionId ?? '')
	);
	const user = await supabaseAuth<{ identities?: SupabaseIdentity[] }>(env, '/user', {
		method: 'GET',
		accessToken: session.supabaseAccessToken
	});
	return { identities: (user.identities ?? []).map(toPublicIdentity) };
}

export async function unlinkOAuthIdentity(identityId: string, env: Env, context: RequestContext) {
	if (!identityId) throw new ApiError(400, 'Identity ID is required.');
	const session = await refreshStoredSession(
		env,
		await getOwnedSession(env, context.deviceId, context.activeSessionId ?? '')
	);
	const coordinatorId = env.IDENTITY_UNLINKER.idFromName(session.userId);
	const coordinator = env.IDENTITY_UNLINKER.get(coordinatorId);
	const response = await coordinator.fetch(
		new Request('https://identity-unlinker/unlink', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ identityId, accessToken: session.supabaseAccessToken })
		})
	);
	if (!response.ok) {
		const result = (await response.json()) as { error?: unknown };
		throw new ApiError(
			response.status,
			typeof result.error === 'string' ? result.error : 'Unable to disconnect this account.'
		);
	}
	return listOAuthIdentities(env, context);
}

export function validateReturnTo(value: string | null, env: Env) {
	if (!value) throw new ApiError(400, 'App return URL is required.');
	let returnUrl: URL;
	try {
		returnUrl = new URL(value);
	} catch {
		throw new ApiError(400, 'Invalid app return URL.');
	}
	if (returnUrl.username === '' && returnUrl.password === '' && isAppReturn(value)) {
		return returnUrl.toString();
	}
	const allowedOrigins = new Set(
		(env.CORS_ORIGINS ?? '')
			.split(',')
			.map((origin) => origin.trim())
			.filter(Boolean)
	);
	if (
		!allowedOrigins.has(returnUrl.origin) ||
		returnUrl.username !== '' ||
		returnUrl.password !== '' ||
		(returnUrl.protocol !== 'https:' &&
			returnUrl.hostname !== 'localhost' &&
			returnUrl.hostname !== '127.0.0.1')
	) {
		throw new ApiError(400, 'App return URL is not allowed.');
	}
	return returnUrl.toString();
}

function oauthCallbackUrl(env: Env, flowId: string) {
	const base = env.API_PUBLIC_URL ?? env.SUPABASE_URL;
	const callback = new URL('/v1/auth/oauth/callback', base);
	callback.searchParams.set('flow', flowId);
	return callback.toString();
}

function redirectWithResult(
	headers: Headers,
	returnTo: string,
	status: 'success' | 'error',
	reason: string,
	intent?: OAuthFlow['intent']
) {
	const redirect = new URL(returnTo);
	redirect.searchParams.set('oauth', status);
	redirect.searchParams.set('oauth_reason', reason);
	redirect.searchParams.delete('oauth_intent');
	if (intent) redirect.searchParams.set('oauth_intent', intent);
	headers.set('location', redirect.toString());
	return new Response(null, { status: 302, headers });
}

function oauthFlowKey(flowId: string) {
	return `oauth-flow:${flowId}`;
}

function oauthFlowRecoveryKey(flowId: string) {
	return `oauth-flow-recovery:${flowId}`;
}

function defaultReturnTo(env: Env) {
	const firstAllowedOrigin = (env.CORS_ORIGINS ?? '')
		.split(',')
		.map((origin) => origin.trim())
		.find(Boolean);
	return firstAllowedOrigin ?? 'http://localhost:1351';
}

export function randomBase64Url(length: number) {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createCodeChallenge(verifier: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
	let binary = '';
	for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toPublicIdentity(identity: SupabaseIdentity) {
	const data = identity.identity_data ?? {};
	const displayName = firstString(data, [
		'full_name',
		'name',
		'user_name',
		'preferred_username',
		'login'
	]);
	const email = firstString(data, ['email']);
	return {
		id: identity.identity_id,
		provider: identity.provider,
		displayName,
		email,
		createdAt: identity.created_at ?? null
	};
}

function firstString(data: Record<string, unknown>, keys: string[]) {
	for (const key of keys) {
		const value = data[key];
		if (typeof value === 'string' && value.trim()) return value.trim();
	}
	return null;
}

function isOAuthFlow(value: unknown): value is OAuthFlow {
	if (!value || typeof value !== 'object') return false;
	const flow = value as Partial<OAuthFlow>;
	return (
		typeof flow.flowId === 'string' &&
		typeof flow.deviceId === 'string' &&
		isOAuthProvider(flow.provider) &&
		(flow.intent === 'sign-in' || flow.intent === 'link') &&
		typeof flow.codeVerifier === 'string' &&
		typeof flow.returnTo === 'string' &&
		(flow.sessionId === null || typeof flow.sessionId === 'string')
	);
}

function isOAuthFlowRecovery(value: unknown): value is OAuthFlowRecovery {
	if (!value || typeof value !== 'object') return false;
	const recovery = value as Partial<OAuthFlowRecovery>;
	return (
		typeof recovery.flowId === 'string' &&
		typeof recovery.deviceId === 'string' &&
		(recovery.intent === 'sign-in' || recovery.intent === 'link') &&
		typeof recovery.returnTo === 'string' &&
		(recovery.sessionId === null || typeof recovery.sessionId === 'string') &&
		typeof recovery.expiresAt === 'number'
	);
}
