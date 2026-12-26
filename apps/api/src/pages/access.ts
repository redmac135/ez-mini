import { ApiError } from '../http/errors.ts';
import type { Env, StoredSession } from '../types.ts';
import { linkRest } from './links.ts';

export interface PageAccess {
	ownerId: string;
	role: 'owner' | 'edit' | 'view';
	headSeq: string;
	/** The page's text shows the photo that was asked about. */
	showsPhoto: boolean;
}

/** What a visitor presents to open a page by link: its public address, its unlisted key, or both. */
export interface PageLinkCredential {
	route: { username: string; page: string } | null;
	keyHash: string | null;
}

/**
 * What the caller may do with a page, decided by the database for the signed-in account and the
 * link together. Throws a 404 for a page that is not open to them, the same as for a missing one.
 */
export async function loadPageAccess(
	env: Env,
	session: StoredSession | null,
	page: { id: string; link?: PageLinkCredential; photoId?: string }
): Promise<PageAccess> {
	if (page.link && !page.link.route && !page.link.keyHash) {
		throw new ApiError(404, 'Page link not found.');
	}
	const answer = await linkRest<{
		page_id: string;
		owner_id: string;
		role: PageAccess['role'];
		enabled: boolean;
		head_seq: string;
		shows_photo: boolean;
	}>(env, session, '/rpc/get_page_access', {
		method: 'POST',
		schema: 'blank',
		body: {
			p_page_id: page.id,
			p_username_slug: page.link?.route?.username ?? null,
			p_page_slug: page.link?.route?.page ?? null,
			p_key_hash: page.link?.keyHash ?? null,
			p_photo_id: page.photoId ?? null,
			p_worker_key: env.CRDT_WORKER_KEY ?? null
		}
	});
	if (
		answer?.page_id !== page.id ||
		!['owner', 'edit', 'view'].includes(answer.role) ||
		typeof answer.owner_id !== 'string' ||
		!answer.owner_id ||
		!/^\d+$/.test(String(answer.head_seq))
	) {
		throw new ApiError(502, 'Invalid page access response.');
	}
	if (!answer.enabled) throw new ApiError(404, 'Page not found.');
	return {
		ownerId: answer.owner_id,
		role: answer.role,
		headSeq: String(answer.head_seq),
		showsPhoto: answer.shows_photo === true
	};
}
