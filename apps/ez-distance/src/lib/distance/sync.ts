import { createPushLog, createSyncEngine, keepBoth } from '@ez/sync';
import { DistanceStorage } from './storage.ts';
import { stableStringify } from './stable-json.ts';
import type { PageData, StoredPage } from './types.ts';

/** A page as the API sends and stores it. */
export type RemotePage = {
	id: string;
	user_id: string;
	data: PageData;
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
};

export interface DistanceApi {
	listPages(options?: { since?: string | null; signal?: AbortSignal }): Promise<RemotePage[]>;
	upsertPage(page: RemotePage, options?: { signal?: AbortSignal }): Promise<RemotePage>;
}

export function toLocalPage(remote: RemotePage): StoredPage {
	return {
		id: remote.id,
		userId: remote.user_id,
		kind: 'page',
		data: remote.data,
		createdAt: remote.created_at,
		updatedAt: remote.updated_at,
		deletedAt: remote.deleted_at,
		lastSyncedAt: null,
		lastRemoteChangeAt: remote.sync_updated_at
	};
}

export function toRemotePage(page: StoredPage, userId: string): RemotePage {
	return {
		id: page.id,
		user_id: userId,
		data: page.data,
		created_at: page.createdAt,
		updated_at: page.updatedAt,
		sync_updated_at: page.lastRemoteChangeAt ?? '',
		deleted_at: page.deletedAt
	};
}

/** Marks the older of two edits in its name, unless that would make it too long for the server. */
function markCopy(page: StoredPage): StoredPage {
	const name = `${page.data.name} (copy)`.trim();
	return name.length > 120 ? page : { ...page, data: { ...page.data, name } };
}

/**
 * Two-way sync of one account's pages, the same way connect syncs records: the page is the
 * unit, the newer edit (by device clock) keeps it and the older one becomes a copy, deletes are
 * tombstones, and the server's `sync_updated_at` cursor fetches only what changed.
 */
export async function syncDistancePages(api: DistanceApi, userId: string, signal?: AbortSignal) {
	const pushes = createPushLog('distance:pushes');
	let originalPages: StoredPage[] = [];
	const result = await createSyncEngine<StoredPage, RemotePage>({
		pull: (since) => api.listPages({ since, signal }),
		push: (page) => {
			pushes.add(page.id, page.updated_at);
			return api.upsertPage(page, { signal });
		},
		getLocal: async () => {
			originalPages = await DistanceStorage.loadPages(userId);
			return originalPages;
		},
		saveLocal: (pages) => DistanceStorage.saveSyncResults(userId, originalPages, pages),
		toRemote: (page) => toRemotePage(page, userId),
		toLocal: toLocalPage,
		getId: (page) => page.id,
		pullIsDelta: true,
		getSince: (pages) => {
			const cursors = pages
				.map((page) => page.lastRemoteChangeAt ?? null)
				.filter((value): value is string => value !== null && value !== '');
			return cursors.length
				? cursors.reduce((latest, value) => (value > latest ? value : latest))
				: null;
		},
		getLocalUpdatedAt: (page) => page.updatedAt,
		getRemoteUpdatedAt: (page) => page.updated_at,
		getLocalDeletedAt: (page) => page.deletedAt,
		getRemoteDeletedAt: (page) => page.deleted_at,
		getLastSyncedAt: (page) => page.lastSyncedAt,
		setLastSyncedAt: (page, value) => ({ ...page, lastSyncedAt: value }),
		areStatesEqual: (local, remote) =>
			(local.deletedAt ?? null) === (remote.deleted_at ?? null) &&
			stableStringify(local.data) === stableStringify(remote.data),
		onConflict: (local, _remote, { push, remote }) =>
			keepBoth(local, remote, {
				push,
				pushes,
				sameContent: (a, b) => a.data.name === b.data.name && a.data.text === b.data.text,
				markCopy
			})
	}).sync();
	return { ...result, items: await DistanceStorage.loadPages(userId) };
}
