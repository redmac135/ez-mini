import { ApiError } from '../http/errors.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, RequestContext } from '../types.ts';
import { requireActiveSession } from './session-store.ts';

const USERNAME_MAX_LENGTH = 64;

type UsernameRecord = { username?: string; slug?: string };
type UsernameClaim = UsernameRecord & { claimed: boolean };

export async function getUsername(env: Env, context: RequestContext) {
	const session = await requireActiveSession(env, context, { cookieOnly: true });
	const result = await supabaseRest<UsernameRecord | Record<string, never>>(
		env,
		session,
		'/rpc/get_username',
		{ method: 'POST', schema: 'blank', body: {} }
	);
	return typeof result.username === 'string' && typeof result.slug === 'string'
		? { username: result.username, usernameSlug: result.slug }
		: { username: null, usernameSlug: null };
}

export async function updateUsername(request: Request, env: Env, context: RequestContext) {
	const session = await requireActiveSession(env, context, { cookieOnly: true });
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
