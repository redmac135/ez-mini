import { ApiError } from '../http/errors.ts';
import { supabaseRest } from '../supabase/client.ts';
import type { Env, StoredSession } from '../types.ts';
import type { PageShareRole } from './shares.ts';

const DELIVERY_ERROR = 'Could not send the invitation. Wait a moment and try again.';
const INVITE_EMAIL_PATTERN =
	/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export async function inviteToPage(
	env: Env,
	session: StoredSession,
	pageId: string,
	email: string,
	role: PageShareRole
) {
	// Accept a single bare mailbox, never display names or a recipient list.
	if (!INVITE_EMAIL_PATTERN.test(email) || email.indexOf('@') > 64) {
		throw new ApiError(400, 'Enter a valid email address.');
	}
	const apiKey = env.RESEND_API_KEY;
	if (!apiKey) throw new ApiError(503, 'Email invitations are unavailable. Try again later.');
	const endpoint = invitationDeliveryEndpoint(env);

	const reservation = await supabaseRest<
		{ share: unknown } | { limited: true } | { delivery_id: string; lease_id: string }
	>(env, session, '/rpc/reserve_page_invitation', {
		method: 'POST',
		schema: 'blank',
		body: { p_page_id: pageId, p_email: email, p_role: role }
	});
	if (!reservation || typeof reservation !== 'object') throw new ApiError(502, DELIVERY_ERROR);
	if ('share' in reservation) return reservation;
	if ('limited' in reservation) {
		throw new ApiError(429, 'Invitation limit reached. Wait and try again.');
	}
	if (!reservation.delivery_id || !reservation.lease_id) throw new ApiError(502, DELIVERY_ERROR);

	// This URL identifies a page but confers no access. Do not include a recipient,
	// page title/content, an auth token, or a caller-supplied redirect destination.
	const url = new URL(
		env.ENVIRONMENT === 'development' ? 'http://localhost:1351/' : 'https://blank.ethanzhao.ca/'
	);
	url.searchParams.set('invite', pageId);
	try {
		const response = await fetch(endpoint, {
			method: 'POST',
			// Workers support only 'follow' and 'manual'; a redirect then fails the `ok` check.
			redirect: 'manual',
			signal: AbortSignal.timeout(4000),
			headers: {
				authorization: `Bearer ${apiKey}`,
				'content-type': 'application/json',
				'Idempotency-Key': `blank-invite/${reservation.delivery_id}`
			},
			body: JSON.stringify({
				from: 'blank@send.ethanzhao.ca',
				to: [email],
				subject: 'You’re invited to a page on ez-blank',
				text: `Someone invited you to a page on ez-blank. Sign up or sign in with this email address to open it:\n\n${url}\n\nIf you weren’t expecting this, you can ignore this email.`
			})
		});
		if (!response.ok) throw new ApiError(502, DELIVERY_ERROR);
		const result = (await response.json()) as { id?: unknown } | null;
		if (typeof result?.id !== 'string' || !result.id) throw new ApiError(502, DELIVERY_ERROR);
	} catch {
		throw new ApiError(502, DELIVERY_ERROR);
	}

	return supabaseRest(env, session, '/rpc/finish_page_invitation', {
		method: 'POST',
		schema: 'blank',
		body: { p_page_id: pageId, p_email: email, p_lease_id: reservation.lease_id }
	});
}

/** Development mail must never leave the machine, even with a mistaken mailbox URL. */
export function invitationDeliveryEndpoint(env: Pick<Env, 'ENVIRONMENT' | 'DEV_MAILBOX_URL'>) {
	if (env.ENVIRONMENT !== 'development') return 'https://api.resend.com/emails';
	let endpoint: URL;
	try {
		endpoint = new URL(env.DEV_MAILBOX_URL ?? '');
	} catch {
		throw new ApiError(503, 'Development email mailbox is unavailable.');
	}
	if (
		endpoint.protocol !== 'http:' ||
		!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
		endpoint.username ||
		endpoint.password ||
		endpoint.pathname !== '/emails' ||
		endpoint.search ||
		endpoint.hash
	) {
		throw new ApiError(503, 'Development email mailbox is unavailable.');
	}
	return endpoint.toString();
}
