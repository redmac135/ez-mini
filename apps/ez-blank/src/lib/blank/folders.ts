/**
 * Folders for pages (issue #52). An account's folders, and where it files each page, are its
 * own: they sync between its devices through `/folders` and are never shown to the people a
 * page is shared with.
 *
 * There is one level of folders, with no folders inside folders, and a page is in one folder
 * at most. The account's own pages that are in no folder make up Pages. A page shared with the
 * account always shows in Shared with me, and may also be filed in one folder.
 *
 * The state lives in the device's settings store under one key per account and changes only
 * through the pure functions here. Every change is stamped with its time and marked pending
 * until the server has it; the newer stamp wins when devices disagree. A folder is deleted by a
 * tombstone, so the delete reaches every device. Deleting a folder deletes the account's own
 * pages in it, which the app does through its page delete; shared pages only leave it.
 */

export const FOLDERS_KEY = 'folders';
/** The account's own pages that are in no folder. */
export const ROOT_FOLDER = 'root';
/** Every page others shared with this account, filed or not. */
export const SHARED_FOLDER = 'shared';
export const MAX_FOLDER_NAME_LENGTH = 80;

/** The lock every tab and sync take to change one account's stored folders. */
export function folderLock(scope: string) {
	return `blank-folders:${scope}`;
}

export interface Folder {
	id: string;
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
			folders[folder.id] = {
				id: folder.id,
				name: folder.name,
				createdAt: folder.createdAt,
				updatedAt: folder.updatedAt,
				deletedAt: folder.deletedAt ?? null,
				pending: !!folder.pending
			};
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

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The account's folders, by name. */
export function folderList(state: FolderState): Folder[] {
	return Object.values(state.folders)
		.filter((folder) => folder.deletedAt === null)
		.sort(
			(left, right) => byName.compare(left.name, right.name) || left.id.localeCompare(right.id)
		);
}

/** The folder a page is filed in, or null when it is in none (or its folder was deleted). */
export function folderOfPage(state: FolderState, pageId: string): string | null {
	const folderId = state.placements[pageId]?.folderId ?? null;
	return isLiveFolder(state, folderId) ? folderId : null;
}

type ListedPage = { id: string; access: string; link?: unknown };

/**
 * The pages to list in a sidebar folder, most recently edited first. `editedAt` gives a page's
 * last edit as anything `Date.parse` reads, or a number of milliseconds.
 */
export function pagesInFolder<T extends ListedPage>(
	state: FolderState,
	pages: T[],
	folder: string,
	editedAt: (page: T) => string | number | null | undefined = () => 0
): T[] {
	const listed = pages.filter((page) => {
		if (folder === SHARED_FOLDER) return !isOwnPage(page);
		const filed = folderOfPage(state, page.id);
		if (folder === ROOT_FOLDER) return filed === null && isOwnPage(page);
		return filed === folder;
	});
	const time = (page: T) => {
		const value = editedAt(page);
		const ms = typeof value === 'number' ? value : value ? Date.parse(value) : 0;
		return Number.isFinite(ms) ? ms : 0;
	};
	return listed
		.map((page, index) => ({ page, index, time: time(page) }))
		.sort((left, right) => right.time - left.time || left.index - right.index)
		.map(({ page }) => page);
}

/**
 * What deleting a folder does, for its confirmation: the account's own pages in it are deleted,
 * and pages shared with it only leave the folder.
 */
export function folderContents<T extends ListedPage>(state: FolderState, pages: T[], id: string) {
	const inside = pages.filter((page) => folderOfPage(state, page.id) === id);
	return {
		deleted: inside.filter((page) => isOwnPage(page)),
		unfiled: inside.filter((page) => !isOwnPage(page))
	};
}

export function isOwnPage(page: { access: string; link?: unknown }) {
	return page.access === 'owner' && !page.link;
}

// -----------------------------------------------------------------------------------------
// Changing

export function createFolder(
	state: FolderState,
	folder: { id: string; name: string },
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

/**
 * Marks a folder deleted, on every device, and takes every page out of it. The app deletes the
 * account's own pages that were in it (see `folderContents`) through its page delete.
 */
export function deleteFolder(state: FolderState, id: string, now: string): FolderState {
	const folder = state.folders[id];
	if (!folder || folder.deletedAt !== null) return state;
	const placements = { ...state.placements };
	for (const placement of Object.values(state.placements)) {
		if (placement.folderId === id) {
			placements[placement.pageId] = {
				...placement,
				folderId: null,
				updatedAt: now,
				pending: true
			};
		}
	}
	return {
		...state,
		folders: {
			...state.folders,
			[id]: { ...folder, deletedAt: now, updatedAt: now, pending: true }
		},
		placements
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
