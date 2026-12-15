import type { PageLink } from '$lib/blank/local-store';

export type PageShareRole = 'view' | 'edit';
/** A page opened through a public URL: its route and the access the URL gives. */
export type PageLinkAccess = PageLink;

export interface PageShare {
	email: string;
	role: PageShareRole;
	pending?: boolean;
}

/** private: only the owner and people the page is shared with by email. */
export type PublicLevel = 'private' | PageShareRole;

export interface PageLinkKeyRecord {
	id: string;
	role: PageShareRole;
	label: string;
	created_at: string;
	last_used_at: string | null;
}

export interface PageLinkSettings {
	public: PublicLevel;
	keys: PageLinkKeyRecord[];
}

/** The one time an unlisted link's secret is available: it is not stored anywhere readable. */
export interface CreatedPageLink extends PageLinkKeyRecord {
	key: string;
	username_slug: string;
	page_slug: string;
}

export interface PageLinkSharingApi {
	listLinks(pageId: string, signal: AbortSignal): Promise<PageLinkSettings>;
	setPublicLevel(
		pageId: string,
		level: PublicLevel,
		signal: AbortSignal
	): Promise<{ public: PublicLevel; username_slug?: string; page_slug?: string }>;
	createLink(
		pageId: string,
		role: PageShareRole,
		label: string,
		signal: AbortSignal
	): Promise<CreatedPageLink>;
	revokeLink(pageId: string, keyId: string, signal: AbortSignal): Promise<{ removed: boolean }>;
	getPageSlug(
		pageId: string,
		signal: AbortSignal
	): Promise<{ slug: string | null; username_slug: string | null }>;
	checkPageSlug(
		pageId: string,
		slug: string,
		signal: AbortSignal
	): Promise<{ available: boolean; slug: string | null }>;
	setPageSlug(pageId: string, slug: string, signal: AbortSignal): Promise<{ slug: string }>;
}

export interface PageSharingApi {
	lookup(email: string, signal: AbortSignal): Promise<{ exists: boolean }>;
	list(pageId: string, signal: AbortSignal): Promise<{ shares: PageShare[] }>;
	grant(
		pageId: string,
		email: string,
		role: PageShareRole,
		signal: AbortSignal
	): Promise<{ share: PageShare }>;
	invite(
		pageId: string,
		email: string,
		role: PageShareRole,
		signal: AbortSignal
	): Promise<{ share: PageShare }>;
	remove(pageId: string, email: string, signal: AbortSignal): Promise<{ removed: boolean }>;
}

export function normalizeRecipient(value: string) {
	const email = value.trim().toLowerCase();
	return email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}

/** The `#k=` secret of an unlisted link URL, or null. A shorter key cannot be a real one. */
export function readLinkKey(hash: string) {
	const key = new URLSearchParams(hash.replace(/^#/, '')).get('k');
	return key && /^[A-Za-z0-9_-]{22,86}$/.test(key) ? key : null;
}

/** A link a person can share: the page's route, plus its secret after the `#` when unlisted. */
export function composeLinkUrl(origin: string, username: string, page: string, key?: string) {
	return `${origin}/${username}/${page}${key ? `#k=${key}` : ''}`;
}
