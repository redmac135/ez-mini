/**
 * Folders for pages (issue #52). An account's folders, and where it files each page, are its
 * own: they sync between its devices through `/folders` and are never shown to the people a
 * page is shared with.
 *
 * The state lives in the device's settings store under one key per account and changes only
 * through the pure functions here. Every change is stamped with its time and marked pending
 * until the server has it; the newer stamp wins when devices disagree. A folder is deleted by a
 * tombstone, so the delete reaches every device; its pages and folders move up to its parent.
 */

export const FOLDERS_KEY = 'folders';
/** The top level of a person's own pages. */
export const ROOT_FOLDER = 'root';
/** Pages others shared with this account that it has not filed. */
export const SHARED_FOLDER = 'shared';
export const MAX_FOLDER_NAME_LENGTH = 80;

export interface Folder {
	id: string;
	parentId: string | null;
	name: string;
	createdAt: string;
	updatedAt: string;
	deletedAt: string | null;
	pending: boolean;
}

export interface Placement {
	pageId: string;
	folderId: string | null;
	updatedAt: string;
	pending: boolean;
}

export interface FolderState {
	folders: Record<string, Folder>;
	placements: Record<string, Placement>;
	/** The newest server change already merged, for the next `since`. */
	cursor: string | null;
}

export interface RemoteFolder {
	id: string;
	parent_id: string | null;
	name: string;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
}

export interface RemotePlacement {
	page_id: string;
	folder_id: string | null;
	updated_at: string;
	sync_updated_at: string;
}

export function emptyFolders(): FolderState {
	return { folders: {}, placements: {}, cursor: null };
}

/** What the store holds, made safe to use. */
export function readFolderState(value: unknown): FolderState {
	if (!value || typeof value !== 'object') return emptyFolders();
	const raw = value as Partial<FolderState>;
	const folders: Record<string, Folder> = {};
	for (const folder of Object.values(raw.folders ?? {})) {
		if (folder && typeof folder.id === 'string' && typeof folder.name === 'string') {
			folders[folder.id] = { ...folder, pending: !!folder.pending };
		}
	}
	const placements: Record<string, Placement> = {};
	for (const placement of Object.values(raw.placements ?? {})) {
		if (placement && typeof placement.pageId === 'string') {
			placements[placement.pageId] = { ...placement, pending: !!placement.pending };
		}
	}
	return { folders, placements, cursor: typeof raw.cursor === 'string' ? raw.cursor : null };
}

export function cleanFolderName(name: string) {
	return Array.from(name.replace(/\s+/g, ' ').trim()).slice(0, MAX_FOLDER_NAME_LENGTH).join('');
}

// -----------------------------------------------------------------------------------------
// Reading

export function isLiveFolder(state: FolderState, id: string | null): id is string {
	return !!id && !!state.folders[id] && state.folders[id].deletedAt === null;
}

/** The nearest live folder above `parentId`, skipping deleted ones; null is the top level. */
function liveAncestor(state: FolderState, parentId: string | null): string | null {
	const seen = new Set<string>();
	let current = parentId;
	while (current && !isLiveFolder(state, current)) {
		if (seen.has(current)) return null;
		seen.add(current);
		current = state.folders[current]?.parentId ?? null;
	}
	return current;
}

/**
 * Each live folder's parent. Two devices can each move a folder into the other; a folder caught
 * in such a loop shows at the top level instead of disappearing.
 */
function resolvedParents(state: FolderState) {
	const parents = new Map<string, string | null>();
	for (const folder of Object.values(state.folders)) {
		if (folder.deletedAt === null) parents.set(folder.id, liveAncestor(state, folder.parentId));
	}
	for (const id of parents.keys()) {
		const seen = new Set([id]);
		let current = parents.get(id) ?? null;
		while (current) {
			if (seen.has(current)) {
				parents.set(id, null);
				break;
			}
			seen.add(current);
			current = parents.get(current) ?? null;
		}
	}
	return parents;
}

/** A live folder's parent; null is the top level. */
export function parentOf(state: FolderState, id: string): string | null {
	return resolvedParents(state).get(id) ?? null;
}

/** The folders directly inside `parentId` (null for the top level), by name. */
export function childFolders(state: FolderState, parentId: string | null): Folder[] {
	const parents = resolvedParents(state);
	return Object.values(state.folders)
		.filter((folder) => parents.has(folder.id) && parents.get(folder.id) === parentId)
		.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

/** Every live folder with its depth, in tree order. */
export function folderTree(state: FolderState) {
	const rows: Array<{ folder: Folder; depth: number }> = [];
	const visit = (parentId: string | null, depth: number) => {
		if (depth > 32) return;
		for (const folder of childFolders(state, parentId)) {
			rows.push({ folder, depth });
			visit(folder.id, depth + 1);
		}
	};
	visit(null, 0);
	return rows;
}

/** The folder a page is filed in, or null at the top level. */
export function folderOfPage(state: FolderState, pageId: string): string | null {
	const folderId = state.placements[pageId]?.folderId ?? null;
	if (!folderId) return null;
	// Filed in a folder that was deleted: it shows in that folder's nearest live parent.
	return liveAncestor(state, folderId);
}

/** The folders from the top level down to `id`. */
export function folderPath(state: FolderState, id: string): Folder[] {
	const parents = resolvedParents(state);
	const path: Folder[] = [];
	let current: string | null = isLiveFolder(state, id) ? id : null;
	while (current && path.length < 64) {
		path.unshift(state.folders[current]!);
		current = parents.get(current) ?? null;
	}
	return path;
}

/** The pages to list in a sidebar folder. */
export function pagesInFolder<T extends { id: string; access: string; link?: unknown }>(
	state: FolderState,
	pages: T[],
	folder: string
): T[] {
	return pages.filter((page) => {
		const filed = folderOfPage(state, page.id);
		if (folder === ROOT_FOLDER) return filed === null && isOwnPage(page);
		if (folder === SHARED_FOLDER) return filed === null && !isOwnPage(page);
		return filed === folder;
	});
}

export function isOwnPage(page: { access: string; link?: unknown }) {
	return page.access === 'owner' && !page.link;
}

// -----------------------------------------------------------------------------------------
// Changing

export function createFolder(
	state: FolderState,
	folder: { id: string; name: string; parentId: string | null },
	now: string
): FolderState {
	const name = cleanFolderName(folder.name);
	if (!name) return state;
	return {
		...state,
		folders: {
			...state.folders,
			[folder.id]: {
				id: folder.id,
				parentId: isLiveFolder(state, folder.parentId) ? folder.parentId : null,
				name,
				createdAt: now,
				updatedAt: now,
				deletedAt: null,
				pending: true
			}
		}
	};
}

export function renameFolder(state: FolderState, id: string, name: string, now: string) {
	const folder = state.folders[id];
	const clean = cleanFolderName(name);
	if (!folder || !clean || clean === folder.name) return state;
	return {
		...state,
		folders: { ...state.folders, [id]: { ...folder, name: clean, updatedAt: now, pending: true } }
	};
}

/** Deletes a folder. What was inside it shows in its parent, on every device. */
export function deleteFolder(state: FolderState, id: string, now: string): FolderState {
	const folder = state.folders[id];
	if (!folder || folder.deletedAt !== null) return state;
	return {
		...state,
		folders: {
			...state.folders,
			[id]: { ...folder, deletedAt: now, updatedAt: now, pending: true }
		}
	};
}

/** Files a page in a folder, or at the top level with null. */
export function placePage(
	state: FolderState,
	pageId: string,
	folderId: string | null,
	now: string
): FolderState {
	const target = isLiveFolder(state, folderId) ? folderId : null;
	if ((state.placements[pageId]?.folderId ?? null) === target) return state;
	return {
		...state,
		placements: {
			...state.placements,
			[pageId]: { pageId, folderId: target, updatedAt: now, pending: true }
		}
	};
}

// -----------------------------------------------------------------------------------------
// Syncing

export function pendingFolders(state: FolderState) {
	return Object.values(state.folders).filter((folder) => folder.pending);
}

export function pendingPlacements(state: FolderState) {
	return Object.values(state.placements).filter((placement) => placement.pending);
}

export function toRemoteFolder(folder: Folder) {
	return {
		kind: 'folder' as const,
		id: folder.id,
		parent_id: folder.parentId,
		name: folder.name,
		created_at: folder.createdAt,
		updated_at: folder.updatedAt,
		deleted_at: folder.deletedAt
	};
}

export function toRemotePlacement(placement: Placement) {
	return {
		kind: 'placement' as const,
		page_id: placement.pageId,
		folder_id: placement.folderId,
		updated_at: placement.updatedAt
	};
}

const later = (left: string, right: string) => Date.parse(left) > Date.parse(right);

/**
 * Merges what the server has. A server record replaces this device's copy unless the copy is a
 * newer change not sent yet; a sent change comes back as the server's record and stops pending.
 */
export function mergeRemote(
	state: FolderState,
	remote: { folders: RemoteFolder[]; placements: RemotePlacement[] }
): FolderState {
	const folders = { ...state.folders };
	const placements = { ...state.placements };
	let cursor = state.cursor;
	for (const row of remote.folders) {
		const local = folders[row.id];
		if (!local || !later(local.updatedAt, row.updated_at)) {
			folders[row.id] = {
				id: row.id,
				parentId: row.parent_id,
				name: row.name,
				createdAt: row.created_at,
				updatedAt: row.updated_at,
				deletedAt: row.deleted_at,
				pending: false
			};
		}
		if (!cursor || later(row.sync_updated_at, cursor)) cursor = row.sync_updated_at;
	}
	for (const row of remote.placements) {
		const local = placements[row.page_id];
		if (!local || !later(local.updatedAt, row.updated_at)) {
			placements[row.page_id] = {
				pageId: row.page_id,
				folderId: row.folder_id,
				updatedAt: row.updated_at,
				pending: false
			};
		}
		if (!cursor || later(row.sync_updated_at, cursor)) cursor = row.sync_updated_at;
	}
	return { folders, placements, cursor };
}
