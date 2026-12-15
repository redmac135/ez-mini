import type { PageLink } from '$lib/blank/local-store';

export type PageShareRole = 'view' | 'edit';
/** A page opened through a public URL: its route and the access the URL gives. */
export type PageLinkAccess = PageLink;

export interface PageShare {
	email: string;
	role: PageShareRole;
	pending?: boolean;
}

export interface PageLinkRecord {
	role: PageShareRole;
	created_at: string;
}

export interface CreatedPageLink {
	role: PageShareRole;
	username_slug: string;
	page_slug: string;
}

export interface PageLinkSharingApi {
	listLinks(pageId: string, signal: AbortSignal): Promise<{ links: PageLinkRecord[] }>;
	createLink(pageId: string, role: PageShareRole, signal: AbortSignal): Promise<CreatedPageLink>;
	revokeLink(
		pageId: string,
		role: PageShareRole,
		signal: AbortSignal
	): Promise<{ removed: boolean }>;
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
