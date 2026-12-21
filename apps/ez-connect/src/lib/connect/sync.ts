import { createSyncEngine } from '@ez/sync';
import { ConnectStorage } from './storage.ts';
import { stableStringify } from './stable-json.ts';
import type { RecordKind, StoredConnectRecord } from './types.ts';

/** A record as the API sends and stores it. `data` is the contact's or interaction's fields. */
export type RemoteConnectRecord = {
	id: string;
	user_id: string;
	kind: RecordKind;
	data: StoredConnectRecord['data'];
	created_at: string;
	updated_at: string;
	sync_updated_at: string;
	deleted_at: string | null;
};

export interface ConnectApi {
	listRecords(options?: {
		since?: string | null;
		signal?: AbortSignal;
	}): Promise<RemoteConnectRecord[]>;
	upsertRecord(
		record: RemoteConnectRecord,
		options?: { signal?: AbortSignal }
	): Promise<RemoteConnectRecord>;
}

export function toLocalRecord(remote: RemoteConnectRecord): StoredConnectRecord {
	return {
		id: remote.id,
		userId: remote.user_id,
		kind: remote.kind,
		data: remote.data,
		createdAt: remote.created_at,
		updatedAt: remote.updated_at,
		deletedAt: remote.deleted_at,
		lastSyncedAt: null,
		lastRemoteChangeAt: remote.sync_updated_at
	} as StoredConnectRecord;
}

export function toRemoteRecord(record: StoredConnectRecord, userId: string): RemoteConnectRecord {
	return {
		id: record.id,
		user_id: userId,
		kind: record.kind,
		data: record.data,
		created_at: record.createdAt,
		updated_at: record.updatedAt,
		sync_updated_at: record.lastRemoteChangeAt ?? '',
		deleted_at: record.deletedAt
	};
}

/**
 * Two-way sync of one account's records, the same way Journey syncs entries: a record is the
 * unit, the newer edit (by device clock) wins, deletes are tombstones, and the server's
 * `sync_updated_at` cursor fetches only what changed.
 */
export async function syncConnectRecords(api: ConnectApi, userId: string, signal?: AbortSignal) {
	let originalRecords: StoredConnectRecord[] = [];
	const result = await createSyncEngine<StoredConnectRecord, RemoteConnectRecord>({
		pull: (since) => api.listRecords({ since, signal }),
		push: (record) => api.upsertRecord(record, { signal }),
		getLocal: async () => {
			originalRecords = await ConnectStorage.loadRecords(userId);
			return originalRecords;
		},
		saveLocal: (records) => ConnectStorage.saveSyncResults(userId, originalRecords, records),
		toRemote: (record) => toRemoteRecord(record, userId),
		toLocal: toLocalRecord,
		getId: (record) => record.id,
		pullIsDelta: true,
		getSince: (records) => {
			const cursors = records
				.map((record) => record.lastRemoteChangeAt ?? null)
				.filter((value): value is string => value !== null && value !== '');
			return cursors.length
				? cursors.reduce((latest, value) => (value > latest ? value : latest))
				: null;
		},
		getLocalUpdatedAt: (record) => record.updatedAt,
		getRemoteUpdatedAt: (record) => record.updated_at,
		getLocalDeletedAt: (record) => record.deletedAt,
		getRemoteDeletedAt: (record) => record.deleted_at,
		getLastSyncedAt: (record) => record.lastSyncedAt,
		setLastSyncedAt: (record, value) => ({ ...record, lastSyncedAt: value }),
		areStatesEqual: (local, remote) =>
			local.kind === remote.kind &&
			(local.deletedAt ?? null) === (remote.deleted_at ?? null) &&
			stableStringify(local.data) === stableStringify(remote.data),
		onConflict: async (local, remote, helpers) => {
			if (local.updatedAt > remote.updated_at) return [await helpers.push(local)];
			return [
				{
					...toLocalRecord(remote),
					lastSyncedAt:
						remote.deleted_at && remote.deleted_at > remote.updated_at
							? remote.deleted_at
							: remote.updated_at
				}
			];
		}
	}).sync();
	return { ...result, items: await ConnectStorage.loadRecords(userId) };
}
