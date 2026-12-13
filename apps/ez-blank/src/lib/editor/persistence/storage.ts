import * as Y from 'yjs';
import { defineLocalSchema } from '@ez/sync';
import type { CountVisibility, EditorPreferences, ThemeMode } from '../core/preferences';
import { DEFAULT_PREFERENCES, normalizePreferences } from '../core/preferences';
import {
	createPage,
	createSession,
	normalizeSession,
	sortPagesByRecency,
	type EditorPage,
	type EditorSession
} from '../core/session';
import {
	ANONYMOUS_USERID,
	BLANK_DB_NAME,
	LOCAL_RECORD_FORMAT,
	PAGES_STORE_NAME,
	SETTINGS_STORE_NAME,
	SETTING_ACTIVE_PAGE_ID,
	SETTING_HAS_PROMPTED_FOR_ANONYMOUS_IMPORT,
	SETTING_SPELLCHECK_ENABLED,
	SETTING_THEME,
	SETTING_WORD_COUNT_VISIBILITY,
	USER_ID_INDEX,
	UPDATED_AT_INDEX,
	isPageCrdtState,
	type PageCrdtState,
	type PageRecord,
	type SettingRecord
} from './records';
import {
	createPageDoc,
	hasPendingChanges,
	lineageCompatible,
	readPageText,
	snapshotPageDoc,
	stateHasChangesBeyond,
	type PageText
} from '../collab/page-doc';

export class EditorStorage {
	private static backendPromise: Promise<StorageBackend> | null = null;
	private static memoryBackend = createMemoryBackend();

	static async saveAnonymousState(session: EditorSession, options?: SaveSessionOptions) {
		return this.saveUserState(ANONYMOUS_USERID, session, options);
	}

	static async loadAnonymousState(): Promise<EditorSession> {
		return (await this.loadUserState(ANONYMOUS_USERID)) ?? createSession(ANONYMOUS_USERID);
	}

	static async saveUserState(
		userId: string,
		session: EditorSession,
		options?: SaveSessionOptions
	): Promise<SaveSessionResult> {
		const backend = await this.getBackend();
		return backend.saveSession(userId, session, options);
	}

	static async loadUserState(userId: string): Promise<EditorSession | null> {
		// A failed read must reject: null means nothing is stored, and shows a new page.
		const backend = await this.getBackend();
		return backend.loadSession(userId);
	}

	static async loadAnonymousPage(pageId: string): Promise<EditorPage | null> {
		return this.loadUserPage(ANONYMOUS_USERID, pageId);
	}

	static async loadUserPage(userId: string, pageId: string): Promise<EditorPage | null> {
		const backend = await this.getBackend();
		return backend.loadPage(userId, pageId);
	}

	static async loadPreferences(userId = ANONYMOUS_USERID): Promise<EditorPreferences> {
		try {
			const backend = await this.getBackend();
			const [themeMode, countVisibility, spellcheckEnabled] = await Promise.all([
				backend.getSetting<ThemeMode>(userId, SETTING_THEME),
				backend.getSetting<CountVisibility>(userId, SETTING_WORD_COUNT_VISIBILITY),
				backend.getSetting<boolean>(userId, SETTING_SPELLCHECK_ENABLED)
			]);

			return normalizePreferences({
				themeMode,
				countVisibility,
				spellcheckEnabled
			});
		} catch (error) {
			console.error('Failed to load editor preferences:', error);
			return DEFAULT_PREFERENCES;
		}
	}

	static async savePreferences(userId: string, preferences: EditorPreferences) {
		try {
			const backend = await this.getBackend();
			await Promise.all([
				backend.setSetting(userId, SETTING_THEME, preferences.themeMode),
				backend.setSetting(userId, SETTING_WORD_COUNT_VISIBILITY, preferences.countVisibility),
				backend.setSetting(userId, SETTING_SPELLCHECK_ENABLED, preferences.spellcheckEnabled)
			]);
		} catch (error) {
			console.error('Failed to save editor preferences:', error);
		}
	}

	static async hasPromptedForAnonymousImport(userId: string): Promise<boolean> {
		try {
			const backend = await this.getBackend();
			return (
				(await backend.getSetting<boolean>(userId, SETTING_HAS_PROMPTED_FOR_ANONYMOUS_IMPORT)) ===
				true
			);
		} catch (error) {
			console.error('Failed to load anonymous import prompt status:', error);
			return false;
		}
	}

	static async markPromptedForAnonymousImport(userId: string) {
		try {
			const backend = await this.getBackend();
			await backend.setSetting(userId, SETTING_HAS_PROMPTED_FOR_ANONYMOUS_IMPORT, true);
		} catch (error) {
			console.error('Failed to save anonymous import prompt status:', error);
		}
	}

	static async deleteUserData(userId: string) {
		try {
			const backend = await this.getBackend();
			await backend.deleteUserData(userId);
		} catch (error) {
			console.error('Failed to delete user editor data:', error);
		}
	}

	static resetForTests() {
		this.backendPromise = null;
		this.memoryBackend = createMemoryBackend();
	}

	/** Called when another tab needs to upgrade the database and this tab let go of it. */
	static onSuperseded: (() => void) | null = null;

	private static async getBackend(): Promise<StorageBackend> {
		if (!this.backendPromise) {
			const opening =
				typeof indexedDB === 'undefined'
					? Promise.resolve(this.memoryBackend)
					: createIndexedDbBackend();
			this.backendPromise = opening;
			// A failed open is not kept: the next read or write tries again.
			opening.catch(() => {
				if (this.backendPromise === opening) this.backendPromise = null;
			});
		}

		return this.backendPromise;
	}

	/** Forgets the open connection after the browser closed it, so the next use reopens it. */
	static connectionClosed() {
		this.backendPromise = null;
	}
}

const SETTING_SYNC_CURSOR = 'syncCursor';

/**
 * What a page becomes when a tab's copy meets the stored one: the same rules a save applies.
 * Used to bring a stored page into a tab without replacing what the tab has typed.
 */
export function mergeStoredPage(
	stored: EditorPage,
	current: EditorPage,
	writerId?: string
): EditorPage {
	const merged = mergeConcurrentPageRecord(
		toPageRecord(stored, stored.userId),
		toPageRecord(current, stored.userId, writerId)
	);
	return { ...toEditorPage(merged.record), isEphemeral: merged.record.isEphemeral };
}

/**
 * Whether the stored copy of a page lost something the tab still has: the document, the
 * changes in it, or its base. Another tab's save never does this; an older version of the app
 * can. The tab then saves its copy back.
 */
export function storedPageBehind(stored: EditorPage, merged: EditorPage): boolean {
	if (!merged.crdt) return false;
	if (!stored.crdt) return true;
	if (stored.format !== LOCAL_RECORD_FORMAT) return true;
	return (
		(merged.crdt.lineage !== undefined && stored.crdt.lineage !== merged.crdt.lineage) ||
		stateHasChangesBeyond(stored.crdt.state, merged.crdt.state)
	);
}

export interface PageAdoption {
	pageId: string;
	/** The lineage of the document the sync pass replaced with the server's. */
	fromLineage: string;
	/** The text that pass started from, to tell whether a tab edited the page meanwhile. */
	fromContent: string;
}

export interface SaveSessionOptions {
	/** Page removals are explicit so a stale tab cannot prune another tab's new pages. */
	removedPageIds?: string[];
	/** Random per-tab identity; it never participates in the server document identity. */
	writerId?: string;
	/** Pages whose local document a sync pass replaced with the server's on purpose. */
	adoptions?: PageAdoption[];
}

export interface SaveSessionResult {
	/** Conflict copies this save created instead of overwriting a page on another base. */
	forkedIds: string[];
}

interface StorageBackend {
	saveSession(
		userId: string,
		session: EditorSession,
		options?: SaveSessionOptions
	): Promise<SaveSessionResult>;
	loadSession(userId: string): Promise<EditorSession | null>;
	loadPage(userId: string, pageId: string): Promise<EditorPage | null>;
	getSetting<T>(userId: string, key: string): Promise<T | undefined>;
	setSetting(userId: string, key: string, value: unknown): Promise<void>;
	deleteUserData(userId: string): Promise<void>;
}

function createMemoryBackend(): StorageBackend {
	const pages = new Map<string, PageRecord>();
	const settings = new Map<string, SettingRecord>();

	return {
		async saveSession(userId: string, session: EditorSession, options?: SaveSessionOptions) {
			const forkedIds: string[] = [];
			const adoptions = new Map(options?.adoptions?.map((entry) => [entry.pageId, entry]));
			const nextKeys = new Set(session.pages.map((page) => buildCompositeKey(userId, page.id)));
			const explicitRemovals = options?.removedPageIds && new Set(options.removedPageIds);
			for (const [key, page] of pages) {
				if (
					key.startsWith(`${userId}::`) &&
					!nextKeys.has(key) &&
					(explicitRemovals ? explicitRemovals.has(page.id) : true)
				) {
					pages.delete(key);
				}
			}

			for (const page of session.pages) {
				const key = buildCompositeKey(userId, page.id);
				const record = toPageRecord(page, userId, options?.writerId);
				const merged = mergeConcurrentPageRecord(pages.get(key), record, adoptions.get(page.id));
				pages.set(key, merged.record);
				if (merged.fork) {
					pages.set(buildCompositeKey(userId, merged.fork.id), merged.fork);
					forkedIds.push(merged.fork.id);
				}
			}

			settings.set(
				buildCompositeKey(userId, SETTING_ACTIVE_PAGE_ID),
				createSettingRecord(userId, SETTING_ACTIVE_PAGE_ID, session.activePageId)
			);
			settings.set(
				buildCompositeKey(userId, SETTING_SYNC_CURSOR),
				createSettingRecord(userId, SETTING_SYNC_CURSOR, session.syncCursor ?? null)
			);
			return { forkedIds };
		},
		async loadSession(userId: string) {
			const userPages = sortPagesByRecency(
				[...pages.values()]
					.filter((page) => page.userId === userId)
					.map((page) => toEditorPage(page))
			);

			if (userPages.length === 0) {
				return null;
			}

			const activePageId = settings.get(buildCompositeKey(userId, SETTING_ACTIVE_PAGE_ID))?.value;
			return normalizeSession(
				{
					pages: userPages,
					syncCursor: settings.get(buildCompositeKey(userId, SETTING_SYNC_CURSOR))?.value,
					activePageId: typeof activePageId === 'string' ? activePageId : userPages[0].id
				},
				userId
			);
		},
		async loadPage(userId: string, pageId: string) {
			const page = pages.get(buildCompositeKey(userId, pageId));
			return page ? toEditorPage(page) : null;
		},
		async getSetting<T>(userId: string, key: string) {
			return settings.get(buildCompositeKey(userId, key))?.value as T | undefined;
		},
		async setSetting(userId: string, key: string, value: unknown) {
			settings.set(buildCompositeKey(userId, key), createSettingRecord(userId, key, value));
		},
		async deleteUserData(userId: string) {
			for (const key of [...pages.keys()]) {
				if (key.startsWith(`${userId}::`)) {
					pages.delete(key);
				}
			}
			for (const key of [...settings.keys()]) {
				if (key.startsWith(`${userId}::`)) {
					settings.delete(key);
				}
			}
		}
	};
}

async function createIndexedDbBackend(): Promise<StorageBackend> {
	const db = await openDatabase();

	return {
		async saveSession(userId: string, session: EditorSession, options?: SaveSessionOptions) {
			const tx = db.transaction([PAGES_STORE_NAME, SETTINGS_STORE_NAME], 'readwrite');
			const pagesStore = tx.objectStore(PAGES_STORE_NAME);
			const settingsStore = tx.objectStore(SETTINGS_STORE_NAME);
			const userIndex = pagesStore.index(USER_ID_INDEX);
			const existing = await requestToPromise<PageRecord[]>(
				userIndex.getAll(IDBKeyRange.only(userId))
			);
			const existingById = new Map(existing.map((page) => [page.id, page]));
			const nextIds = new Set(session.pages.map((page) => page.id));
			const explicitRemovals = options?.removedPageIds && new Set(options.removedPageIds);
			const forkedIds: string[] = [];
			const adoptions = new Map(options?.adoptions?.map((entry) => [entry.pageId, entry]));

			for (const page of existing) {
				if (!nextIds.has(page.id) && (explicitRemovals ? explicitRemovals.has(page.id) : true)) {
					pagesStore.delete([userId, page.id]);
				}
			}

			for (const page of session.pages) {
				const record = toPageRecord(page, userId, options?.writerId);
				const merged = mergeConcurrentPageRecord(
					existingById.get(page.id),
					record,
					adoptions.get(page.id)
				);
				pagesStore.put(merged.record);
				if (merged.fork) {
					pagesStore.put(merged.fork);
					forkedIds.push(merged.fork.id);
				}
			}

			settingsStore.put(createSettingRecord(userId, SETTING_ACTIVE_PAGE_ID, session.activePageId));
			settingsStore.put(
				createSettingRecord(userId, SETTING_SYNC_CURSOR, session.syncCursor ?? null)
			);
			await transactionToPromise(tx);
			return { forkedIds };
		},
		async loadSession(userId: string) {
			const tx = db.transaction([PAGES_STORE_NAME, SETTINGS_STORE_NAME], 'readonly');
			const pagesStore = tx.objectStore(PAGES_STORE_NAME);
			const settingsStore = tx.objectStore(SETTINGS_STORE_NAME);
			const updatedAtIndex = pagesStore.index(UPDATED_AT_INDEX);

			const [pages, activePageSetting, cursorSetting] = await Promise.all([
				readPagesByUpdatedAtDesc(updatedAtIndex, userId),
				requestToPromise<SettingRecord | undefined>(
					settingsStore.get([userId, SETTING_ACTIVE_PAGE_ID])
				),
				requestToPromise<SettingRecord | undefined>(
					settingsStore.get([userId, SETTING_SYNC_CURSOR])
				)
			]);
			await transactionToPromise(tx);

			if (pages.length === 0) {
				return null;
			}

			return normalizeSession(
				{
					pages: pages.map((page) => toEditorPage(page)),
					syncCursor: cursorSetting?.value,
					activePageId:
						typeof activePageSetting?.value === 'string' ? activePageSetting.value : pages[0]!.id
				},
				userId
			);
		},
		async loadPage(userId: string, pageId: string) {
			const tx = db.transaction(PAGES_STORE_NAME, 'readonly');
			const page = await requestToPromise<PageRecord | undefined>(
				tx.objectStore(PAGES_STORE_NAME).get([userId, pageId])
			);
			await transactionToPromise(tx);
			return page ? toEditorPage(page) : null;
		},
		async getSetting<T>(userId: string, key: string) {
			const tx = db.transaction(SETTINGS_STORE_NAME, 'readonly');
			const setting = await requestToPromise<SettingRecord | undefined>(
				tx.objectStore(SETTINGS_STORE_NAME).get([userId, key])
			);
			await transactionToPromise(tx);
			return setting?.value as T | undefined;
		},
		async setSetting(userId: string, key: string, value: unknown) {
			const tx = db.transaction(SETTINGS_STORE_NAME, 'readwrite');
			tx.objectStore(SETTINGS_STORE_NAME).put(createSettingRecord(userId, key, value));
			await transactionToPromise(tx);
		},
		async deleteUserData(userId: string) {
			const tx = db.transaction([PAGES_STORE_NAME, SETTINGS_STORE_NAME], 'readwrite');
			const pagesStore = tx.objectStore(PAGES_STORE_NAME);
			const settingsStore = tx.objectStore(SETTINGS_STORE_NAME);
			const [pages, settings] = await Promise.all([
				requestToPromise<PageRecord[]>(pagesStore.index(USER_ID_INDEX).getAll(userId)),
				requestToPromise<SettingRecord[]>(settingsStore.index(USER_ID_INDEX).getAll(userId))
			]);

			for (const page of pages) {
				pagesStore.delete([userId, page.id]);
			}
			for (const setting of settings) {
				settingsStore.delete([userId, setting.key]);
			}

			await transactionToPromise(tx);
		}
	};
}

/**
 * Ordered upgrades for the `blank` IndexedDB database. Append a step to change stored data;
 * never edit a released step. docs/versioning.md lists the rules.
 */
export const BLANK_LOCAL_SCHEMA = defineLocalSchema([
	{
		version: 1,
		description:
			'Baseline: pages keyed by [userId, id] with userId and [userId, updatedAt] indexes; settings keyed by [userId, key].',
		upgrade({ db }) {
			if (!db.objectStoreNames.contains(PAGES_STORE_NAME)) {
				const pagesStore = db.createObjectStore(PAGES_STORE_NAME, {
					keyPath: ['userId', 'id']
				});
				pagesStore.createIndex(USER_ID_INDEX, 'userId', { unique: false });
				pagesStore.createIndex(UPDATED_AT_INDEX, ['userId', 'updatedAt'], { unique: false });
			}

			if (!db.objectStoreNames.contains(SETTINGS_STORE_NAME)) {
				const settingsStore = db.createObjectStore(SETTINGS_STORE_NAME, {
					keyPath: ['userId', 'key']
				});
				settingsStore.createIndex(USER_ID_INDEX, 'userId', { unique: false });
			}
		}
	}
]);

async function openDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(BLANK_DB_NAME, BLANK_LOCAL_SCHEMA.version);

		request.onupgradeneeded = (event) => {
			BLANK_LOCAL_SCHEMA.upgrade(request.result, request.transaction!, event.oldVersion);
		};

		request.onsuccess = () => {
			const db = request.result;
			// A newer version of the app in another tab cannot upgrade the database while this tab
			// holds it open. Let go, so that tab is not stuck waiting, and say so.
			db.onversionchange = () => {
				db.close();
				EditorStorage.connectionClosed();
				EditorStorage.onSuperseded?.();
			};
			// The browser closed the connection on its own, for example under storage pressure.
			db.onclose = () => EditorStorage.connectionClosed();
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	});
}

function buildCompositeKey(left: string, right: string) {
	return `${left}::${right}`;
}

function toPageRecord(page: EditorPage, userId: string, writerId?: string): PageRecord {
	return {
		id: page.id,
		userId,
		...(writerId && { writerId }),
		format: LOCAL_RECORD_FORMAT,
		...(page.sharedRole && { sharedRole: page.sharedRole }),
		...(page.link && { link: page.link }),
		serverRevision: page.serverRevision ?? null,
		...(page.crdt && { crdt: page.crdt }),
		editGeneration: page.editGeneration ?? 0,
		title: page.title,
		content: page.content,
		selectionStart: page.selectionStart,
		selectionEnd: page.selectionEnd,
		createdAt: page.createdAt,
		updatedAt: page.updatedAt,
		deletedAt: page.deletedAt,
		lastSyncedAt: page.lastSyncedAt,
		lastKnownRemoteUpdatedAt: page.lastKnownRemoteUpdatedAt,
		lastKnownRemoteDeletedAt: page.lastKnownRemoteDeletedAt,
		syncStatus: page.syncStatus,
		isEphemeral: page.isEphemeral
	};
}

interface MergedPageRecord {
	record: PageRecord;
	/** A copy of text that could not be merged into `record`; save it as its own page. */
	fork?: PageRecord;
}

/**
 * What a page record becomes when a tab saves over what another tab stored. Text on one
 * base always merges as a document, so a tab can never replace a sibling's edits; text on
 * different bases, or text saved without a document, is never silently overwritten either.
 */
function mergeConcurrentPageRecord(
	existing: PageRecord | undefined,
	incoming: PageRecord,
	adoption?: PageAdoption
): MergedPageRecord {
	if (!existing || existing.userId !== incoming.userId) return { record: incoming };

	if (existing.crdt && incoming.crdt) {
		if (lineageCompatible(existing.crdt, incoming.crdt)) {
			return { record: mergeSameBaseRecords(existing, incoming) };
		}
		return mergeAcrossBases(existing, incoming, adoption);
	}

	if (existing.crdt) {
		// A tab that holds the page as plain text must not replace its document. Only a sync
		// pass that replaced the document with the server's, from the text stored now, may.
		if (isAdoptionOf(existing, adoption)) return { record: incoming };
		return {
			record: mergeRecordFields(existing, incoming, {
				text: existing,
				crdt: existing.crdt,
				syncStatus: existing.syncStatus
			})
		};
	}

	return { record: incoming };
}

function isAdoptionOf(existing: PageRecord, adoption: PageAdoption | undefined) {
	return (
		!!adoption &&
		(existing.crdt?.lineage ?? '') === adoption.fromLineage &&
		existing.content === adoption.fromContent
	);
}

function mergeAcrossBases(
	existing: PageRecord,
	incoming: PageRecord,
	adoption: PageAdoption | undefined
): MergedPageRecord {
	if (adoption && (existing.crdt?.lineage ?? '') === adoption.fromLineage) {
		// The server's document replaces the local one. Text another tab added to the old
		// document since the pass began is kept as a copy.
		return {
			record: incoming,
			...(existing.content !== adoption.fromContent && existing.content !== incoming.content
				? { fork: createForkRecord(existing) }
				: {})
		};
	}
	// Documents on different bases cannot merge. Keep what is stored; keep the other text too.
	return {
		record: mergeRecordFields(existing, incoming, {
			text: existing,
			crdt: existing.crdt!,
			syncStatus: existing.syncStatus
		}),
		...(incoming.content !== existing.content ? { fork: createForkRecord(incoming) } : {})
	};
}

function createForkRecord(source: PageRecord): PageRecord {
	const now = new Date().toISOString();
	return {
		id: createForkId(),
		userId: source.userId,
		...(source.writerId && { writerId: source.writerId }),
		title: `${source.title} (Local conflict)`.trim(),
		content: source.content,
		selectionStart: clampOffset(source.selectionStart, source.content.length),
		selectionEnd: clampOffset(source.selectionEnd, source.content.length),
		createdAt: now,
		updatedAt: now,
		deletedAt: null,
		lastSyncedAt: null,
		serverRevision: null,
		editGeneration: 0,
		lastKnownRemoteUpdatedAt: null,
		lastKnownRemoteDeletedAt: null,
		syncStatus: 'dirty',
		isEphemeral: false
	};
}

function createForkId() {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	return `page-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

function mergeSameBaseRecords(existing: PageRecord, incoming: PageRecord): PageRecord {
	const merged = sameCrdtState(existing.crdt!, incoming.crdt!)
		? { text: incoming, crdt: incoming.crdt!, syncStatus: incoming.syncStatus }
		: mergeCrdtStates(existing, existing.crdt!, incoming, incoming.crdt!);
	const syncStatus =
		existing.deletedAt && !incoming.deletedAt
			? mergePageSyncStatus(existing.syncStatus, merged.syncStatus)
			: merged.syncStatus;
	// Whichever side still names the base keeps it named.
	const lineage = incoming.crdt!.lineage ?? existing.crdt!.lineage;
	const crdt =
		lineage && merged.crdt.lineage !== lineage ? { ...merged.crdt, lineage } : merged.crdt;
	return mergeRecordFields(existing, incoming, { ...merged, crdt, syncStatus });
}

function mergeRecordFields(
	existing: PageRecord,
	incoming: PageRecord,
	merged: { text: PageText; crdt: PageCrdtState; syncStatus: PageRecord['syncStatus'] }
): PageRecord {
	return {
		...incoming,
		title: merged.text.title,
		content: merged.text.content,
		selectionStart: clampOffset(incoming.selectionStart, merged.text.content.length),
		selectionEnd: clampOffset(incoming.selectionEnd, merged.text.content.length),
		createdAt: earliestTimestamp(existing.createdAt, incoming.createdAt),
		updatedAt: latestTimestamp(existing.updatedAt, incoming.updatedAt),
		deletedAt: existing.deletedAt ?? incoming.deletedAt,
		lastSyncedAt: latestNullableTimestamp(existing.lastSyncedAt, incoming.lastSyncedAt),
		serverRevision: latestRevision(existing.serverRevision, incoming.serverRevision),
		editGeneration: Math.max(existing.editGeneration ?? 0, incoming.editGeneration ?? 0),
		lastKnownRemoteUpdatedAt: latestNullableTimestamp(
			existing.lastKnownRemoteUpdatedAt,
			incoming.lastKnownRemoteUpdatedAt
		),
		lastKnownRemoteDeletedAt: latestNullableTimestamp(
			existing.lastKnownRemoteDeletedAt,
			incoming.lastKnownRemoteDeletedAt
		),
		syncStatus: merged.syncStatus,
		crdt: merged.crdt
	};
}

// Same-profile tabs may save from the same IndexedDB snapshot. Merge their captured Yjs
// states in the readwrite transaction instead of letting the last stale snapshot replace
// its sibling's local edits.
function mergeCrdtStates(
	existing: PageRecord,
	existingCrdt: PageCrdtState,
	incoming: PageRecord,
	incomingCrdt: PageCrdtState
): { text: PageText; crdt: PageCrdtState; syncStatus: PageRecord['syncStatus'] } {
	const doc = createPageDoc(existingCrdt);
	try {
		const keepsSiblingEdits =
			(!existing.writerId || existing.writerId !== incoming.writerId) &&
			hasPendingChanges(doc, incomingCrdt);
		Y.applyUpdate(doc, incomingCrdt.state);
		const server =
			keepsSiblingEdits && BigInt(existingCrdt.serverSeq) < BigInt(incomingCrdt.serverSeq)
				? existingCrdt
				: incomingCrdt;
		const syncStatus = keepsSiblingEdits
			? mergePageSyncStatus(existing.syncStatus, incoming.syncStatus)
			: incoming.syncStatus;
		return {
			text: readPageText(doc),
			crdt: snapshotPageDoc(
				doc,
				server,
				server.serverSeq,
				incomingCrdt.lineage ?? existingCrdt.lineage
			),
			syncStatus: hasPendingChanges(doc, server) && syncStatus !== 'conflict' ? 'dirty' : syncStatus
		};
	} finally {
		doc.destroy();
	}
}

function sameCrdtState(left: PageCrdtState, right: PageCrdtState) {
	return (
		left.serverSeq === right.serverSeq &&
		sameBytes(left.state, right.state) &&
		sameBytes(left.serverVector, right.serverVector) &&
		sameBytes(left.serverDeletes, right.serverDeletes)
	);
}

function sameBytes(left: Uint8Array | undefined, right: Uint8Array | undefined) {
	if (!left || !right) return left === right;
	return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function mergePageSyncStatus(
	left: PageRecord['syncStatus'],
	right: PageRecord['syncStatus']
): PageRecord['syncStatus'] {
	const priority: Record<PageRecord['syncStatus'], number> = {
		synced: 0,
		pending_push: 1,
		dirty: 2,
		conflict: 3
	};
	return priority[left] >= priority[right] ? left : right;
}

function latestRevision(left: number | null | undefined, right: number | null | undefined) {
	if (left == null) return right ?? null;
	if (right == null) return left;
	return Math.max(left, right);
}

function earliestTimestamp(left: string, right: string) {
	return Date.parse(left) <= Date.parse(right) ? left : right;
}

function latestTimestamp(left: string, right: string) {
	return Date.parse(left) >= Date.parse(right) ? left : right;
}

function latestNullableTimestamp(left: string | null, right: string | null) {
	if (left === null) return right;
	if (right === null) return left;
	return latestTimestamp(left, right);
}

function clampOffset(offset: number, length: number) {
	return Math.max(0, Math.min(offset, length));
}

function toEditorPage(page: PageRecord): EditorPage {
	const nextPage = createPage(page.content, {
		id: page.id,
		userId: page.userId,
		now: page.createdAt,
		isEphemeral: page.isEphemeral
	});

	return {
		...nextPage,
		...(page.sharedRole && { sharedRole: page.sharedRole }),
		...(page.link && { link: page.link }),
		serverRevision: page.serverRevision ?? null,
		...(isPageCrdtState(page.crdt) && { crdt: page.crdt }),
		...(page.format && { format: page.format }),
		editGeneration: page.editGeneration ?? 0,
		title: page.title,
		content: page.content,
		text: page.content,
		selectionStart: page.selectionStart,
		selectionEnd: page.selectionEnd,
		createdAt: page.createdAt,
		updatedAt: page.updatedAt,
		deletedAt: page.deletedAt,
		lastSyncedAt: page.lastSyncedAt,
		lastKnownRemoteUpdatedAt: page.lastKnownRemoteUpdatedAt,
		lastKnownRemoteDeletedAt: page.lastKnownRemoteDeletedAt,
		syncStatus: page.syncStatus,
		isEphemeral: page.isEphemeral
	};
}

function createSettingRecord(userId: string, key: string, value: unknown): SettingRecord {
	return {
		userId,
		key,
		value,
		updatedAt: new Date().toISOString()
	};
}

function readPagesByUpdatedAtDesc(index: IDBIndex, userId: string): Promise<PageRecord[]> {
	return new Promise((resolve, reject) => {
		const pages: PageRecord[] = [];
		const range = IDBKeyRange.bound([userId, ''], [userId, '\uffff']);
		const request = index.openCursor(range, 'prev');

		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor) {
				resolve(pages);
				return;
			}

			pages.push(cursor.value as PageRecord);
			cursor.continue();
		};

		request.onerror = () => reject(request.error);
	});
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function transactionToPromise(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
		transaction.onabort = () =>
			reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
	});
}
