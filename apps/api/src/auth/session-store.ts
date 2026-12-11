import { clearCookie, parseCookies, setCookie } from '../http/cookies.ts';
import { ApiError } from '../http/errors.ts';
import { supabaseAuth } from '../supabase/client.ts';
import type {
	Env,
	PublicSession,
	RequestContext,
	StoredSession,
	SupabaseSessionResponse
} from '../types.ts';

export const DEVICE_COOKIE = 'ez_mini_device_id';
export const ACTIVE_SESSION_COOKIE = 'ez_mini_active_session_id';

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 90;

export async function getRequestContext(
	request: Request,
	env: Env,
	headers: Headers
): Promise<RequestContext> {
	const cookies = parseCookies(request.headers.get('cookie'));
	const deviceId = cookies.get(DEVICE_COOKIE) ?? crypto.randomUUID();
	if (!cookies.has(DEVICE_COOKIE)) {
		setCookie(headers, DEVICE_COOKIE, deviceId, env);
	}

	return {
		deviceId,
		activeSessionId: cookies.get(ACTIVE_SESSION_COOKIE) ?? null,
		headers
	};
}

export async function requireActiveSession(env: Env, context: RequestContext) {
	if (!context.activeSessionId) {
		throw new ApiError(401, 'No active session.');
	}

	const session = await getOwnedSession(env, context.deviceId, context.activeSessionId);
	return refreshStoredSession(env, session, false);
}

export async function refreshStoredSession(
	env: Env,
	session: StoredSession,
	touchLastUsedAt = false
) {
	const nowSeconds = Math.floor(Date.now() / 1000);
	if (session.expiresAt && session.expiresAt - nowSeconds > 60) {
		if (!touchLastUsedAt) return session;
		const touchedSession = { ...session, lastUsedAt: Date.now() };
		await putSession(env, touchedSession);
		return touchedSession;
	}

	const refreshed = await supabaseAuth<SupabaseSessionResponse>(
		env,
		'/token?grant_type=refresh_token',
		{
			method: 'POST',
			body: { refresh_token: session.supabaseRefreshToken }
		}
	);
	const nextSession = {
		...session,
		email: refreshed.user.email ?? null,
		supabaseAccessToken: refreshed.access_token,
		supabaseRefreshToken: refreshed.refresh_token,
		displayName: getPersistedDisplayName(refreshed.user.user_metadata) ?? session.displayName,
		expiresAt: refreshed.expires_at ?? session.expiresAt,
		lastUsedAt: touchLastUsedAt ? Date.now() : session.lastUsedAt
	};
	await putSession(env, nextSession);
	return nextSession;
}

export async function getSessionResponse(env: Env, context: RequestContext) {
	let activeSession: StoredSession | null = null;
	// A session KV cannot return may just not have reached this location yet, so its
	// cookie stays. Only a refresh the auth server rejects clears it.
	const stored = context.activeSessionId
		? await findOwnedSession(env, context.deviceId, context.activeSessionId)
		: null;
	if (stored) {
		try {
			activeSession = await refreshStoredSession(env, stored, false);
		} catch (error) {
			if (!handleConfirmedInvalidActiveSession(context, error, env)) throw error;
		}
	}

	const storedSessions = await listDeviceSessions(env, context.deviceId);
	const sessions = moveActiveSessionFirst(
		includeSession(storedSessions, activeSession).map((session) =>
			activeSession?.sessionId === session.sessionId ? activeSession : session
		),
		context.activeSessionId
	);
	return {
		activeSession:
			sessions
				.map((session) => toPublicSession(session, context.activeSessionId))
				.find((session) => session.sessionId === context.activeSessionId) ?? null,
		sessions: sessions.map((session) => toPublicSession(session, context.activeSessionId))
	};
}

export async function getAccountSessionsResponse(env: Env, context: RequestContext) {
	const storedSessions = await listDeviceSessionsIncluding(env, context.deviceId, [
		context.activeSessionId
	]);
	const sessions = moveActiveSessionFirst(
		await Promise.all(
			storedSessions.map(async (storedSession) => {
				let session: StoredSession;
				try {
					session = await refreshStoredSession(env, storedSession, false);
				} catch (error) {
					if (storedSession.sessionId === context.activeSessionId) {
						handleConfirmedInvalidActiveSession(context, error, env);
					}
					return storedSession;
				}
				try {
					return await refreshDisplayName(env, session);
				} catch {
					return session;
				}
			})
		),
		context.activeSessionId
	);
	return {
		activeSession:
			sessions
				.map((session) => toPublicSession(session, context.activeSessionId))
				.find((session) => session.sessionId === context.activeSessionId) ?? null,
		sessions: sessions.map((session) => toPublicSession(session, context.activeSessionId))
	};
}

async function refreshDisplayName(env: Env, session: StoredSession) {
	const user = await supabaseAuth<{
		id: string;
		email?: string | null;
		user_metadata?: Record<string, unknown>;
	}>(env, '/user', {
		method: 'GET',
		accessToken: session.supabaseAccessToken
	});
	if (user.id !== session.userId) throw new ApiError(401, 'Account changed.');
	const displayName = getPersistedDisplayName(user.user_metadata) || session.displayName;
	const email = user.email ?? null;
	if (displayName === session.displayName && email === session.email) return session;
	const updatedSession = { ...session, displayName, email };
	await putSession(env, updatedSession);
	return updatedSession;
}

export async function listDeviceSessions(env: Env, deviceId: string) {
	const sessions = env.DEVICE_SESSIONS
		? await callDeviceSessions<unknown[]>(env.DEVICE_SESSIONS, { op: 'list', deviceId })
		: await listKvSessions(env, deviceId);
	return sessions
		.filter((session): session is StoredSession => isStoredSession(session))
		.sort((left, right) => right.lastUsedAt - left.lastUsedAt);
}

/** Also reads the given sessions by key, which can find a session list() does not show yet. */
export async function listDeviceSessionsIncluding(
	env: Env,
	deviceId: string,
	sessionIds: (string | null)[]
) {
	let sessions = await listDeviceSessions(env, deviceId);
	for (const sessionId of new Set(sessionIds)) {
		if (!sessionId || sessions.some((session) => session.sessionId === sessionId)) continue;
		sessions = includeSession(sessions, await findOwnedSession(env, deviceId, sessionId));
	}
	return sessions;
}

async function listKvSessions(env: Env, deviceId: string) {
	const list = await env.SESSIONS.list<StoredSession>({ prefix: sessionKeyPrefix(deviceId) });
	return Promise.all(list.keys.map((entry) => env.SESSIONS.get(entry.name, 'json')));
}

async function callDeviceSessions<T>(
	namespace: DurableObjectNamespace,
	body: { op: string; deviceId: string; [field: string]: unknown }
) {
	const response = await namespace.get(namespace.idFromName(body.deviceId)).fetch(
		new Request('https://device-sessions/', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		})
	);
	if (!response.ok) throw new ApiError(503, 'Session storage is unavailable.');
	return (await response.json()) as T;
}

export async function getOwnedSession(env: Env, deviceId: string, sessionId: string) {
	if (!sessionId) {
		throw new ApiError(401, 'No active session.');
	}

	const session = await findOwnedSession(env, deviceId, sessionId);
	if (!session) {
		throw new ApiError(401, 'Session not found.');
	}

	return session;
}

async function findOwnedSession(env: Env, deviceId: string, sessionId: string) {
	const session = env.DEVICE_SESSIONS
		? await callDeviceSessions<unknown>(env.DEVICE_SESSIONS, { op: 'get', deviceId, sessionId })
		: await env.SESSIONS.get(sessionKey(deviceId, sessionId), 'json');
	return isStoredSession(session) ? session : null;
}

/** KV list() can lag a put(), so a session read by its key is kept even when not listed yet. */
function includeSession(sessions: StoredSession[], session: StoredSession | null) {
	return session && !sessions.some((entry) => entry.sessionId === session.sessionId)
		? [session, ...sessions]
		: sessions;
}

export async function putSession(env: Env, session: StoredSession) {
	if (env.DEVICE_SESSIONS) {
		await callDeviceSessions(env.DEVICE_SESSIONS, {
			op: 'put',
			deviceId: session.deviceId,
			sessionId: session.sessionId,
			value: session,
			ttlSeconds: SESSION_TTL_SECONDS
		});
	}
	await env.SESSIONS.put(sessionKey(session.deviceId, session.sessionId), JSON.stringify(session), {
		expirationTtl: SESSION_TTL_SECONDS
	});
}

export async function getDeviceUserSessionId(deviceId: string, userId: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(JSON.stringify([deviceId, userId]))
	);
	const encoded = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
	return `account-${encoded}`;
}

export async function deleteSession(env: Env, session: StoredSession) {
	if (env.DEVICE_SESSIONS) {
		await callDeviceSessions(env.DEVICE_SESSIONS, {
			op: 'delete',
			deviceId: session.deviceId,
			sessionId: session.sessionId
		});
	}
	await env.SESSIONS.delete(sessionKey(session.deviceId, session.sessionId));
}

export function isConfirmedInvalidSessionError(error: unknown) {
	if (!(error instanceof ApiError)) return false;
	if (error.status === 401) return true;
	return (
		error.status === 400 &&
		/invalid\s+refresh\s+token|refresh\s+token.*(?:not found|expired)/i.test(error.message)
	);
}

function handleConfirmedInvalidActiveSession(context: RequestContext, error: unknown, env: Env) {
	if (!isConfirmedInvalidSessionError(error)) return false;
	context.activeSessionId = null;
	clearActiveSession(context.headers, env);
	return true;
}

function getPersistedDisplayName(metadata: Record<string, unknown> | undefined) {
	const value = metadata?.display_name;
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function activateSession(headers: Headers, sessionId: string, env: Env) {
	setCookie(headers, ACTIVE_SESSION_COOKIE, sessionId, env);
}

export function clearActiveSession(headers: Headers, env: Env) {
	clearCookie(headers, ACTIVE_SESSION_COOKIE, env);
}

export function sessionKey(deviceId: string, sessionId: string) {
	return `${sessionKeyPrefix(deviceId)}${sessionId}`;
}

function sessionKeyPrefix(deviceId: string) {
	return `device:${deviceId}:session:`;
}

function moveActiveSessionFirst(sessions: StoredSession[], activeSessionId: string | null) {
	if (!activeSessionId) return sessions;
	const activeIndex = sessions.findIndex((session) => session.sessionId === activeSessionId);
	if (activeIndex <= 0) return sessions;
	return [
		sessions[activeIndex],
		...sessions.slice(0, activeIndex),
		...sessions.slice(activeIndex + 1)
	];
}

function toPublicSession(session: StoredSession, activeSessionId: string | null): PublicSession {
	return {
		sessionId: session.sessionId,
		userId: session.userId,
		email: session.email,
		username: session.username || session.email || session.userId,
		displayName: session.displayName || session.email || session.userId,
		createdAt: session.createdAt,
		lastUsedAt: session.lastUsedAt,
		active: session.sessionId === activeSessionId
	};
}

function isStoredSession(value: unknown): value is StoredSession {
	if (!value || typeof value !== 'object') {
		return false;
	}

	const record = value as Record<string, unknown>;
	return (
		typeof record.sessionId === 'string' &&
		typeof record.deviceId === 'string' &&
		typeof record.userId === 'string' &&
		(typeof record.email === 'string' || record.email === null) &&
		(record.username === undefined ||
			typeof record.username === 'string' ||
			record.username === null) &&
		(record.displayName === undefined ||
			typeof record.displayName === 'string' ||
			record.displayName === null) &&
		typeof record.supabaseAccessToken === 'string' &&
		typeof record.supabaseRefreshToken === 'string' &&
		(typeof record.expiresAt === 'number' || record.expiresAt === null) &&
		typeof record.createdAt === 'number' &&
		typeof record.lastUsedAt === 'number'
	);
}
