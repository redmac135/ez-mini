import { createPushLog, createSyncEngine, keepBoth } from '@ez/sync';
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

/** What someone wrote. Goals, snoozes and the like change often and aren't worth a second record. */
function writtenPart(record: StoredConnectRecord) {
	if (record.kind === 'interaction') {
		const { type, contactIds, date, channel, place, note } = record.data;
		return { type, contactIds, date, channel, place, note };
	}
	const { firstName, lastName, company, howWeMet, tags, channels, birthday, city, notes } =
		record.data;
	return {
		firstName,
		lastName,
		company: company ?? '',
		howWeMet: howWeMet ?? '',
		tags: tags ?? [],
		channels,
		birthday,
		city,
		notes
	};
}

const withCopy = (text: string, max: number) =>
	text.length + 7 > max ? text : `${text} (copy)`.trim();

/** Marks the older of two edits: a contact in its name, a check-in or meetup in its note. */
function markCopy(record: StoredConnectRecord): StoredConnectRecord {
	return record.kind === 'contact'
		? { ...record, data: { ...record.data, lastName: withCopy(record.data.lastName, 200) } }
		: { ...record, data: { ...record.data, note: withCopy(record.data.note, 1000) } };
}

/**
 * Two-way sync of one account's records, the same way Journey syncs entries: a record is the
 * unit, the newer edit (by device clock) keeps it and the older one becomes a copy, deletes are
 * tombstones, and the server's `sync_updated_at` cursor fetches only what changed.
 */
export async function syncConnectRecords(api: ConnectApi, userId: string, signal?: AbortSignal) {
	const pushes = createPushLog('connect:pushes');
	let originalRecords: StoredConnectRecord[] = [];
	const result = await createSyncEngine<StoredConnectRecord, RemoteConnectRecord>({
		pull: (since) => api.listRecords({ since, signal }),
		push: (record) => {
			pushes.add(record.id, record.updated_at);
			return api.upsertRecord(record, { signal });
		},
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
		onConflict: (local, _remote, { push, remote }) =>
			keepBoth(local, remote, {
				push,
				pushes,
				sameContent: (a, b) => stableStringify(writtenPart(a)) === stableStringify(writtenPart(b)),
				markCopy
			})
	}).sync();
	return { ...result, items: await ConnectStorage.loadRecords(userId) };
}
