import type { PageView } from '$lib/blank/workspace';

export interface ExportedPage {
	id: string;
	title: string;
	content: string;
	createdAt: string;
	updatedAt: string;
}

/**
 * The account's own pages as plain text, from this device. Shared pages and pages opened
 * through public URLs belong to someone else and are left out, and so are untouched drafts.
 */
export function exportPages(pages: readonly PageView[]): { pages: ExportedPage[] } {
	return {
		pages: pages
			.filter((page) => page.access === 'owner' && !page.link && !page.draft && !page.loading)
			.map(({ id, title, content, createdAt, updatedAt }) => ({
				id,
				title,
				content,
				createdAt,
				updatedAt
			}))
	};
}
