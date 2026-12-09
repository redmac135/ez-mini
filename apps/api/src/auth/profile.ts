import { ApiError } from '../http/errors.ts';
import { supabaseAuth, supabaseRest } from '../supabase/client.ts';
import type {
	Env,
	RequestContext,
	SupabaseSessionResponse,
	SupabaseUserProfile
} from '../types.ts';
import { listDeviceSessions, putSession, requireActiveSession } from './session-store.ts';

const USERNAME_MAX_LENGTH = 80;
const RESERVED_USERNAME_SLUGS = new Set([
	'admin',
	'api',
	'assets',
	'auth',
	'login',
	'logout',
	'pages',
	'profile',
	'settings',
	'share',
	'static',
	'www'
]);

export async function getProfile(env: Env, context: RequestContext) {
	const session = await requireActiveSession(env, context);
	const user = await supabaseAuth<SupabaseUserProfile>(env, '/user', {
		method: 'GET',
		accessToken: session.supabaseAccessToken
	});
	let customDisplayName = readCustomDisplayName(user.user_metadata);
	let displayName = customDisplayName ?? getDefaultDisplayName(user);
	if (!customDisplayName) {
		displayName = await persistInitialDisplayName(env, session.supabaseAccessToken, user);
		customDisplayName = displayName;
	}
	let claimed = await supabaseRest<{ username?: string; slug?: string } | Record<string, never>>(
		env,
		session,
		'/rpc/get_username',
		{ method: 'POST', schema: 'blank', body: {} }
	);
	if (!claimed.slug && canClaimUsername(displayName)) {
		const initialClaim = await supabaseRest<{ claimed: boolean; username?: string; slug?: string }>(
			env,
			session,
			'/rpc/claim_username',
			{ method: 'POST', schema: 'blank', body: { p_username: displayName } }
		);
		if (initialClaim.claimed) claimed = initialClaim;
	}
	const username = typeof claimed.username === 'string' ? claimed.username : displayName;
	const usernameSlug = typeof claimed.slug === 'string' ? claimed.slug : null;
	await cacheDisplayName(env, context.deviceId, user.id, username);
	return {
		displayName: username,
		customDisplayName: usernameSlug ? username : customDisplayName,
		username,
		usernameSlug
	};
}

export async function persistInitialDisplayName(
	env: Env,
	accessToken: string,
	user: SupabaseSessionResponse['user']
) {
	const existing = readCustomDisplayName(user.user_metadata);
	if (existing) return existing;
	const displayName = getDefaultDisplayName(user);
	const updatedUser = await supabaseAuth<SupabaseUserProfile>(env, '/user', {
		method: 'PUT',
		accessToken,
		body: { data: { display_name: displayName } }
	});
	return readCustomDisplayName(updatedUser.user_metadata) ?? displayName;
}

export async function updateProfile(request: Request, env: Env, context: RequestContext) {
	const session = await requireActiveSession(env, context);
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw new ApiError(400, 'A username is required.');
	}
	const rawUsername =
		body && typeof body === 'object'
			? ((body as Record<string, unknown>).username ??
				(body as Record<string, unknown>).displayName)
			: null;
	if (typeof rawUsername !== 'string') throw new ApiError(400, 'A username is required.');
	const displayName = rawUsername.trim();
	if (displayName.length > USERNAME_MAX_LENGTH) {
		throw new ApiError(400, `Username must be ${USERNAME_MAX_LENGTH} characters or fewer.`);
	}
	const claim = await supabaseRest<{ claimed: boolean; username?: string; slug?: string }>(
		env,
		session,
		'/rpc/claim_username',
		{ method: 'POST', schema: 'blank', body: { p_username: displayName } }
	);
	if (!claim.claimed)
		throw new ApiError(409, 'That username link is already taken. Choose another.');

	const user = await supabaseAuth<SupabaseUserProfile>(env, '/user', {
		method: 'PUT',
		accessToken: session.supabaseAccessToken,
		body: { data: { display_name: displayName || null } }
	});
	const customDisplayName = readCustomDisplayName(user.user_metadata);
	const resolvedDisplayName = customDisplayName ?? getDefaultDisplayName(user);
	await cacheDisplayName(env, context.deviceId, user.id, resolvedDisplayName);
	return {
		displayName: resolvedDisplayName,
		customDisplayName,
		username: claim.username ?? displayName,
		usernameSlug: claim.slug ?? null
	};
}

async function cacheDisplayName(env: Env, deviceId: string, userId: string, displayName: string) {
	const sessions = await listDeviceSessions(env, deviceId);
	await Promise.all(
		sessions
			.filter((session) => session.userId === userId)
			.map((session) => putSession(env, { ...session, displayName }))
	);
}

function readCustomDisplayName(metadata: Record<string, unknown> | undefined) {
	const value = metadata?.display_name;
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function canClaimUsername(value: string) {
	if (value.length > 64 || !/^[A-Za-z0-9 ._-]+$/.test(value)) return false;
	const slug = value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
	return slug.length >= 3 && slug.length <= 32 && !RESERVED_USERNAME_SLUGS.has(slug);
}

export function getInitialUsername(user: SupabaseUserProfile) {
	for (const identity of [...(user.identities ?? [])].sort((left, right) =>
		(left.created_at ?? '').localeCompare(right.created_at ?? '')
	)) {
		const data = identity.identity_data ?? {};
		for (const key of ['user_name', 'preferred_username', 'login', 'full_name', 'name']) {
			const value = data[key];
			if (typeof value === 'string' && value.trim()) return value.trim();
		}
	}
	return user.email?.trim() || user.id;
}

function getDefaultDisplayName(user: SupabaseUserProfile) {
	return getInitialUsername(user);
}
