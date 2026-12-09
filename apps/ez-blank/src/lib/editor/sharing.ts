import type { PageShareRole } from './persistence/records';
import type { EditorSession } from './core/session';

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

export function mergeScopedLinkPages(
	targetSession: EditorSession,
	currentSession: EditorSession,
	targetUserId: string
): EditorSession {
	const targetPages = targetSession.pages.filter(
		(page) => !page.link || page.userId === targetUserId
	);
	const ownedPageIds = new Set(targetPages.filter((page) => !page.link).map((page) => page.id));
	const currentLinks = currentSession.pages.filter(
		(page) => page.link && page.userId === targetUserId && !ownedPageIds.has(page.id)
	);
	const currentLinksById = new Map(currentLinks.map((page) => [page.id, page]));
	const pages = targetPages.map((page) =>
		page.link ? (currentLinksById.get(page.id) ?? page) : page
	);
	const includedIds = new Set(pages.map((page) => page.id));
	pages.push(...currentLinks.filter((page) => !includedIds.has(page.id)));
	const isActive = (id: string) => pages.some((page) => page.id === id && page.deletedAt === null);
	const activePageId = isActive(currentSession.activePageId)
		? currentSession.activePageId
		: isActive(targetSession.activePageId)
			? targetSession.activePageId
			: (pages.find((page) => page.deletedAt === null)?.id ?? targetSession.activePageId);
	return { ...targetSession, pages, activePageId };
}

export function normalizeRecipient(value: string) {
	const email = value.trim().toLowerCase();
	return email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}
