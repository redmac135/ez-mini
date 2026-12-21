import { defineLocalSchema } from '@ez/sync';
import { stableStringify } from './stable-json.ts';
import { ANONYMOUS_USER_ID, type StoredConnectRecord } from './types.ts';

const DB_NAME = 'connect';
const STORE_NAME = 'records';
const SETTINGS_STORE_NAME = 'settings';
const USER_ID_INDEX = 'userId';

type StorageBackend = {
	loadRecords(userId: string): Promise<StoredConnectRecord[]>;
	saveRecords(records: StoredConnectRecord[]): Promise<void>;
	saveSyncResults(
		userId: string,
		originalRecords: StoredConnectRecord[],
		syncedRecords: StoredConnectRecord[]
	): Promise<void>;
	claimAnonymousRecords(userId: string): Promise<void>;
	hasPromptedForAnonymousImport(userId: string): Promise<boolean>;
	markPromptedForAnonymousImport(userId: string): Promise<void>;
};

/**
 * The device's copy of every contact and interaction, per account (`anonymous` when signed
 * out). IndexedDB is the source of truth on the device; sync only merges into it.
 */
export class ConnectStorage {
	private static backendPromise: Promise<StorageBackend> | null = null;
	private static memoryBackend = createMemoryBackend();

	static async loadRecords(userId: string | null) {
		return (await this.backend()).loadRecords(userId ?? ANONYMOUS_USER_ID);
	}

	static async saveRecords(records: StoredConnectRecord[]) {
		return (await this.backend()).saveRecords(records);
	}

	static async saveSyncResults(
		userId: string,
		originalRecords: StoredConnectRecord[],
		syncedRecords: StoredConnectRecord[]
	) {
		return (await this.backend()).saveSyncResults(userId, originalRecords, syncedRecords);
	}

	static async claimAnonymousRecords(userId: string) {
		return (await this.backend()).claimAnonymousRecords(userId);
	}

	static async hasPromptedForAnonymousImport(userId: string) {
		return (await this.backend()).hasPromptedForAnonymousImport(userId);
	}

	static async markPromptedForAnonymousImport(userId: string) {
		return (await this.backend()).markPromptedForAnonymousImport(userId);
	}

	static resetForTests() {
		this.backendPromise = null;
		this.memoryBackend = createMemoryBackend();
	}

	private static backend() {
		if (!this.backendPromise) {
			this.backendPromise =
				typeof indexedDB === 'undefined' ? Promise.resolve(this.memoryBackend) : openIndexedDb();
			// A failed open is retried on the next call instead of failing forever.
			this.backendPromise.catch(() => (this.backendPromise = null));
		}
		return this.backendPromise;
	}
}

/**
 * A record from storage replaces the one in memory only when nothing changed it in between,
 * so a sync never overwrites an edit made while it ran.
 */
export function sameStoredRecord(left: StoredConnectRecord, right: StoredConnectRecord) {
	return (
		left.id === right.id &&
		left.userId === right.userId &&
		left.kind === right.kind &&
		left.updatedAt === right.updatedAt &&
		left.deletedAt === right.deletedAt &&
		(left.lastSyncedAt ?? null) === (right.lastSyncedAt ?? null) &&
		(left.lastRemoteChangeAt ?? null) === (right.lastRemoteChangeAt ?? null) &&
		stableStringify(left.data) === stableStringify(right.data)
	);
}

function compareRecords(a: StoredConnectRecord, b: StoredConnectRecord) {
	return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function createMemoryBackend(): StorageBackend {
	const records = new Map<string, StoredConnectRecord>();
	const promptedUsers = new Set<string>();
	return {
		async loadRecords(userId) {
			return [...records.values()]
				.filter((record) => record.userId === userId)
				.map((record) => structuredClone(record))
				.sort(compareRecords);
		},
		async saveRecords(next) {
			for (const record of next) records.set(record.id, structuredClone(record));
		},
		async saveSyncResults(userId, originalRecords, syncedRecords) {
			const originalById = new Map(originalRecords.map((record) => [record.id, record]));
			const syncedById = new Map(syncedRecords.map((record) => [record.id, record]));
			for (const original of originalRecords) {
				const current = records.get(original.id);
				if (!current || current.userId !== userId || !sameStoredRecord(current, original)) continue;
				const synced = syncedById.get(original.id);
				if (synced) records.set(original.id, structuredClone(synced));
				else records.delete(original.id);
			}
			for (const synced of syncedRecords) {
				if (synced.userId === userId && !originalById.has(synced.id) && !records.has(synced.id)) {
					records.set(synced.id, structuredClone(synced));
				}
			}
		},
		async claimAnonymousRecords(userId) {
			for (const [id, record] of records) {
				if (record.userId === ANONYMOUS_USER_ID) records.set(id, { ...record, userId });
			}
		},
		async hasPromptedForAnonymousImport(userId) {
			return promptedUsers.has(userId);
		},
		async markPromptedForAnonymousImport(userId) {
			promptedUsers.add(userId);
		}
	};
}

/**
 * Ordered upgrades for the `connect` IndexedDB database. Append a step to change stored data;
 * never edit a released step. docs/versioning.md lists the rules.
 */
export const CONNECT_LOCAL_SCHEMA = defineLocalSchema([
	{
		version: 1,
		description:
			'Baseline: records (contacts and interactions) keyed by id with a userId index; settings keyed by [userId, key].',
		upgrade({ db, transaction }) {
			const store = db.objectStoreNames.contains(STORE_NAME)
				? transaction.objectStore(STORE_NAME)
				: db.createObjectStore(STORE_NAME, { keyPath: 'id' });
			if (!store.indexNames.contains(USER_ID_INDEX))
				store.createIndex(USER_ID_INDEX, USER_ID_INDEX);
			if (!db.objectStoreNames.contains(SETTINGS_STORE_NAME)) {
				db.createObjectStore(SETTINGS_STORE_NAME, { keyPath: ['userId', 'key'] });
			}
		}
	}
]);

function openIndexedDb(): Promise<StorageBackend> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, CONNECT_LOCAL_SCHEMA.version);
		request.onupgradeneeded = (event) => {
			CONNECT_LOCAL_SCHEMA.upgrade(request.result, request.transaction!, event.oldVersion);
		};
		request.onerror = () => reject(request.error ?? new Error('Could not open Connect storage.'));
		request.onblocked = () => reject(new Error('Close other Connect tabs to finish updating.'));
		request.onsuccess = () => {
			const db = request.result;
			db.onversionchange = () => db.close();
			resolve({
				loadRecords(userId) {
					return run<StoredConnectRecord[]>(db, STORE_NAME, 'readonly', (store, setResult) => {
						const read = store.index(USER_ID_INDEX).getAll(userId);
						read.onsuccess = () =>
							setResult((read.result as StoredConnectRecord[]).sort(compareRecords));
					});
				},
				saveRecords(records) {
					return run(db, STORE_NAME, 'readwrite', (store) => {
						for (const record of records) store.put(record);
					});
				},
				saveSyncResults(userId, originalRecords, syncedRecords) {
					return run(db, STORE_NAME, 'readwrite', (store) => {
						const read = store.index(USER_ID_INDEX).getAll(userId);
						read.onsuccess = () => {
							const current = new Map(
								(read.result as StoredConnectRecord[]).map((record) => [record.id, record])
							);
							const originalById = new Map(originalRecords.map((record) => [record.id, record]));
							const syncedById = new Map(syncedRecords.map((record) => [record.id, record]));
							for (const original of originalRecords) {
								const now = current.get(original.id);
								if (!now || !sameStoredRecord(now, original)) continue;
								const synced = syncedById.get(original.id);
								if (synced) store.put(synced);
								else store.delete(original.id);
							}
							for (const synced of syncedRecords) {
								if (
									synced.userId === userId &&
									!originalById.has(synced.id) &&
									!current.has(synced.id)
								) {
									store.put(synced);
								}
							}
						};
					});
				},
				claimAnonymousRecords(userId) {
					return run(db, STORE_NAME, 'readwrite', (store) => {
						const read = store.index(USER_ID_INDEX).getAll(ANONYMOUS_USER_ID);
						read.onsuccess = () => {
							for (const record of read.result as StoredConnectRecord[]) {
								store.put({ ...record, userId });
							}
						};
					});
				},
				hasPromptedForAnonymousImport(userId) {
					return run<boolean>(db, SETTINGS_STORE_NAME, 'readonly', (store, setResult) => {
						const read = store.get([userId, 'hasPromptedForAnonymousImport']);
						read.onsuccess = () => setResult(read.result?.value === true);
					});
				},
				markPromptedForAnonymousImport(userId) {
					return run(db, SETTINGS_STORE_NAME, 'readwrite', (store) => {
						store.put({
							userId,
							key: 'hasPromptedForAnonymousImport',
							value: true,
							updatedAt: new Date().toISOString()
						});
					});
				}
			});
		};
	});
}

function run<T = void>(
	db: IDBDatabase,
	storeName: string,
	mode: IDBTransactionMode,
	start: (store: IDBObjectStore, setResult: (result: T) => void) => void
) {
	return new Promise<T>((resolve, reject) => {
		const tx = db.transaction(storeName, mode);
		let result: T;
		start(tx.objectStore(storeName), (next) => (result = next));
		tx.oncomplete = () => resolve(result);
		tx.onerror = () => reject(tx.error ?? new Error('Connect storage transaction failed.'));
		tx.onabort = () => reject(tx.error ?? new Error('Connect storage transaction was aborted.'));
	});
}
