import { EXAMPLE_TEXT, HELP_NOTE } from './document.ts';
import { ANONYMOUS_USER_ID, type PageData, type Positions, type StoredPage } from './types.ts';

type Clock = { now?: () => string; newId?: () => string };

const nowIso = () => new Date().toISOString();
const randomId = () => crypto.randomUUID();

export const MAX_PAGE_NAME = 120;

export function cleanPageName(name: string) {
	return name.trim().replace(/\s+/g, ' ').slice(0, MAX_PAGE_NAME) || 'Untitled';
}

/** Spots rounded to whole px, so a page stays small and equal pictures compare equal. */
export function roundPositions(positions: Positions): Positions {
	return Object.fromEntries(
		Object.entries(positions).map(([id, p]) => [id, { x: Math.round(p.x), y: Math.round(p.y) }])
	);
}

export function createPage(
	userId: string | null,
	data: Partial<PageData> = {},
	clock: Clock = {}
): StoredPage {
	const at = (clock.now ?? nowIso)();
	return {
		id: (clock.newId ?? randomId)(),
		userId: userId ?? ANONYMOUS_USER_ID,
		kind: 'page',
		data: {
			name: cleanPageName(data.name ?? 'Untitled'),
			text: data.text ?? `${HELP_NOTE}\n\n`,
			positions: roundPositions(data.positions ?? {})
		},
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		lastSyncedAt: null,
		lastRemoteChangeAt: null
	};
}

/** The first page on a device that has none, so the map isn't blank the first time. */
export function createExamplePage(userId: string | null, clock: Clock = {}) {
	return createPage(userId, { name: 'Example', text: EXAMPLE_TEXT }, clock);
}

export function updatePage(
	page: StoredPage,
	data: Partial<PageData>,
	clock: Clock = {}
): StoredPage {
	return {
		...page,
		data: {
			name: data.name !== undefined ? cleanPageName(data.name) : page.data.name,
			text: data.text ?? page.data.text,
			positions: data.positions ? roundPositions(data.positions) : page.data.positions
		},
		updatedAt: (clock.now ?? nowIso)()
	};
}

export function deletePage(page: StoredPage, clock: Clock = {}): StoredPage {
	const at = (clock.now ?? nowIso)();
	return { ...page, deletedAt: at, updatedAt: at };
}

export function livePages(pages: StoredPage[]) {
	return pages
		.filter((page) => !page.deletedAt)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
