import { ApiError } from '../http/errors.ts';
import { supabaseAuth, supabaseRest } from '../supabase/client.ts';
import type { Env, RequestContext, SupabaseUserProfile } from '../types.ts';
import { getInitialUsername } from './profile.ts';
import { requireActiveSession } from './session-store.ts';

const USERNAME_MAX_LENGTH = 64;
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

type UsernameRecord = { username?: string; slug?: string };
type UsernameClaim = UsernameRecord & { claimed: boolean };

export async function getUsername(env: Env, context: RequestContext) {
	const session = await requireActiveSession(env, context);
	const result = await supabaseRest<UsernameRecord | Record<string, never>>(
		env,
		session,
		'/rpc/get_username',
		{ method: 'POST', schema: 'blank', body: {} }
	);
	if (typeof result.username === 'string' && typeof result.slug === 'string') {
		return { username: result.username, usernameSlug: result.slug };
	}
	const user = await supabaseAuth<SupabaseUserProfile>(env, '/user', {
		method: 'GET',
		accessToken: session.supabaseAccessToken
	});
	const initialUsername = getInitialUsername(user);
	if (!canClaimUsername(initialUsername)) return { username: null, usernameSlug: null };
	const claim = await supabaseRest<UsernameClaim>(env, session, '/rpc/claim_username', {
		method: 'POST',
		schema: 'blank',
		body: { p_username: initialUsername }
	});
	return claim.claimed
		? { username: claim.username ?? initialUsername, usernameSlug: claim.slug ?? null }
		: { username: null, usernameSlug: null };
}

export async function updateUsername(request: Request, env: Env, context: RequestContext) {
	const session = await requireActiveSession(env, context);
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw new ApiError(400, 'A username is required.');
	}
	const rawUsername =
		body && typeof body === 'object' ? (body as Record<string, unknown>).username : null;
	if (typeof rawUsername !== 'string') throw new ApiError(400, 'A username is required.');
	const username = rawUsername.trim();
	if (!username || username.length > USERNAME_MAX_LENGTH) {
		throw new ApiError(400, `Username must be between 1 and ${USERNAME_MAX_LENGTH} characters.`);
	}
	const claim = await supabaseRest<UsernameClaim>(env, session, '/rpc/claim_username', {
		method: 'POST',
		schema: 'blank',
		body: { p_username: username }
	});
	if (!claim.claimed || typeof claim.username !== 'string' || typeof claim.slug !== 'string') {
		throw new ApiError(409, 'That username is already taken. Choose another.');
	}
	return { username: claim.username, usernameSlug: claim.slug };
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
