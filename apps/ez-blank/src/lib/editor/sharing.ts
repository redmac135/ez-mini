import type { PageShareRole } from './persistence/records';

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
	token: string;
	username_slug: string | null;
	page_slug: string | null;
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
