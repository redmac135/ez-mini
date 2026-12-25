import { defineLocalSchema } from '@ez/sync';
import * as Y from 'yjs';

/**
 * Where a device keeps its pages: IndexedDB, shared by every tab of this browser profile.
 *
 * Each page is a page record plus an append-only log of Yjs updates. Tabs only ever add to the
 * log, so two tabs saving at once can never overwrite each other; the document is whatever the
 * log merges to, in any order. A local edit is stored `pending` until the server has it.
 *
 * Every change that reads before it writes does both in one IndexedDB transaction, so it acts
 * on the state at that instant even with other tabs writing. In particular an update is only
 * stored while its page record exists: once a page is deleted or its access revoked, a stale
 * tab's late save is dropped instead of bringing the page back.
 */

export type PageAccess = 'owner' | 'edit' | 'view';

export interface PageLink {
	/** Route of the page: a public URL such as `/ann/notes`, or `/share` for an unlisted link, which names nothing. */
	path: string;
	/** The access the server last granted; the server decides it again on every request. */
	role: 'view' | 'edit';
	/**
	 * The secret of an unlisted link, from the part after the `#` of its URL. It stays on this device
	 * so reopening the page works, and goes to the server only in the x-ez-link-key header.
	 */
	key?: string;
}

export interface PageMeta {
	/** The account (user ID) the page belongs to on this device, or `anonymous`. */
	scope: string;
	id: string;
	access: PageAccess;
	/** Present for a page opened through a public URL. */
	link?: PageLink;
	createdAt: string;
	/** When the page last changed, here or on the server. Orders the page list. */
	updatedAt: string;
	/** The owner deleted the page here; kept until the server has the delete. */
	deletedAt: string | null;
	/** The server has the page: it was created there, or it came from there. */
	remote: boolean;
	/** The server's update log position already stored here. */
	serverSeq: string;
	/**
	 * The page's title as the server's page list gave it, shown while the page's text is still
	 * on its way, so a device catching up lists every page at once.
	 */
	title?: string;
	/** Listed by the server but its text not fetched yet: the page shows as loading. */
	awaitingText?: boolean;
}

export interface StoredUpdate {
	key: number;
	update: Uint8Array;
	/** A local edit the server does not have yet. */
	pending: boolean;
}

export interface StoredPage {
	meta: PageMeta;
	updates: StoredUpdate[];
	/** The device holds edits of the page the server does not have, among `updates` or not. */
	pending: boolean;
}

export interface PendingUpdates {
	keys: number[];
	updates: Uint8Array[];
}

export type RemoteWrite = 'stored' | 'gone' | 'skipped';

export interface LocalStore {
	/** False when this browser keeps nothing after the tab closes. */
	readonly durable: boolean;
	/**
	 * Every page of a scope. With `afterKey`, each comes with only the updates stored after that
	 * one: what a tab that has read the scope before is missing.
	 */
	loadScope(scope: string, afterKey?: number): Promise<StoredPage[]>;
	loadPage(scope: string, id: string): Promise<StoredPage | null>;
	/** Page records without their updates. */
	listPages(scope: string): Promise<PageMeta[]>;
	getMeta(scope: string, id: string): Promise<PageMeta | null>;
	/** A page's record, and whether the device holds edits the server does not have, without its text. */
	getStatus(scope: string, id: string): Promise<Omit<StoredPage, 'updates'> | null>;
	/**
	 * Stores a local edit. `create` is the record of a page this tab is saving for the first
	 * time. Returns false, storing nothing, when the page is gone.
	 */
	addLocalUpdate(
		scope: string,
		id: string,
		update: Uint8Array,
		create?: PageMeta
	): Promise<boolean>;
	/**
	 * Stores updates that came from the server and moves the page's log position forward to
	 * `headSeq`. With `afterSeq`, stores only when the page is exactly at that position, so a
	 * live update several tabs received is stored once and never past a gap.
	 */
	addRemoteUpdates(
		scope: string,
		id: string,
		updates: Uint8Array[],
		headSeq: string,
		options?: { afterSeq?: string; patch?: Partial<PageMeta> }
	): Promise<RemoteWrite>;
	/** Creates or replaces a page record, keeping its stored updates. */
	putMeta(meta: PageMeta): Promise<void>;
	/**
	 * Creates or replaces the record of a page opened through a link, keeping its log position.
	 * Returns false, storing nothing, when the scope holds the page as its own or shared with it:
	 * a link never takes the place of that.
	 */
	putLinkMeta(meta: PageMeta): Promise<boolean>;
	/** Changes an existing page record. Returns null when the page is gone. */
	updateMeta(scope: string, id: string, patch: Partial<PageMeta>): Promise<PageMeta | null>;
	/** Removes a page and everything stored for it. */
	removePage(scope: string, id: string): Promise<void>;
	/** Drops every stored update of a page and changes its record, to load it again from the server. */
	resetPage(scope: string, id: string, patch: Partial<PageMeta>): Promise<void>;
	pendingPageIds(scope: string): Promise<string[]>;
	readPending(scope: string, id: string): Promise<PendingUpdates>;
	/** The server has these local edits now. */
	markPushed(scope: string, id: string, keys: number[]): Promise<void>;
	/** Merges a page's log into at most one pushed and one pending update. */
	compact(scope: string, id: string): Promise<void>;
	/** Moves pages to another scope as unsent local pages, as when adding them to an account. */
	movePages(from: string, to: string, ids: string[]): Promise<void>;
	deleteScope(scope: string): Promise<void>;
	getSetting<T>(scope: string, key: string): Promise<T | undefined>;
	putSetting(scope: string, key: string, value: unknown): Promise<void>;
}

const DB_NAME = 'blank-pages';
const PAGES = 'pages';
const UPDATES = 'updates';
const SETTINGS = 'settings';

/**
 * Upgrade steps of the `blank-pages` database (docs/versioning.md). Blank 4 starts this
 * database; the `blank` database of earlier versions is left as it was.
 */
export const BLANK_LOCAL_SCHEMA = defineLocalSchema([
	{
		version: 1,
		description:
			'Baseline: page records keyed by [scope, id]; an update log keyed by an auto key with [scope, pageId], [scope, pending] and scope indexes; settings keyed by [scope, key].',
		upgrade({ db }) {
			if (!db.objectStoreNames.contains(PAGES)) {
				const pages = db.createObjectStore(PAGES, { keyPath: ['scope', 'id'] });
				pages.createIndex('scope', 'scope');
			}
			if (!db.objectStoreNames.contains(UPDATES)) {
				const updates = db.createObjectStore(UPDATES, { keyPath: 'key', autoIncrement: true });
				updates.createIndex('page', ['scope', 'pageId']);
				updates.createIndex('pending', ['scope', 'pending']);
				updates.createIndex('scope', 'scope');
			}
			if (!db.objectStoreNames.contains(SETTINGS)) {
				db.createObjectStore(SETTINGS, { keyPath: ['scope', 'key'] });
			}
		}
	}
]);

interface UpdateRow {
	key?: number;
	scope: string;
	pageId: string;
	update: Uint8Array;
	/** 1 while the server does not have this local edit. IndexedDB cannot index booleans. */
	pending: 0 | 1;
}

const maxSeq = (left: string, right: string) => (BigInt(left) >= BigInt(right) ? left : right);
export const laterTime = (left: string, right: string) => (left >= right ? left : right);

/**
 * Opens the device store. A browser without IndexedDB keeps pages in memory only, with
 * `durable` false so the app can say so. A store that exists but cannot be opened is an
 * error: the pages saved in it are still there, so the app must not start a new, empty set.
 */
export async function openLocalStore(
	indexedDb: IDBFactory | undefined = globalThis.indexedDB
): Promise<LocalStore> {
	if (!indexedDb) return createMemoryStore({ durable: false });
	return openIndexedDbStore(indexedDb);
}

function request<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

function finished(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
		tx.onerror = () => reject(tx.error);
	});
}

async function openIndexedDbStore(indexedDb: IDBFactory): Promise<LocalStore> {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const open = indexedDb.open(DB_NAME, BLANK_LOCAL_SCHEMA.version);
		open.onupgradeneeded = (event) => {
			BLANK_LOCAL_SCHEMA.upgrade(open.result, open.transaction!, event.oldVersion);
		};
		open.onsuccess = () => resolve(open.result);
		open.onerror = () => reject(open.error);
		open.onblocked = () => reject(new Error('Local storage is blocked by another tab.'));
	});
	// A newer version of the app upgrading the store closes this connection instead of waiting.
	db.onversionchange = () => db.close();

	const tx = (stores: string[], mode: IDBTransactionMode) => db.transaction(stores, mode);

	/** Runs `body` in one read-write transaction and resolves once it has committed. */
	async function write<T>(stores: string[], body: (t: IDBTransaction) => Promise<T>): Promise<T> {
		const t = tx(stores, 'readwrite');
		const done = finished(t);
		try {
			const result = await body(t);
			await done;
			return result;
		} catch (error) {
			try {
				t.abort();
			} catch {
				// Already finished.
			}
			await done.catch(() => {});
			throw error;
		}
	}

	async function pageRows(store: IDBObjectStore, scope: string, id: string) {
		return (await request(store.index('page').getAll([scope, id]))) as UpdateRow[];
	}

	/** The scope's edits the server does not have, usually none or a few. */
	async function pendingRows(t: IDBTransaction, scope: string) {
		const index = t.objectStore(UPDATES).index('pending');
		return (await request(index.getAll([scope, 1]))) as UpdateRow[];
	}

	return {
		durable: true,

		async loadScope(scope, afterKey) {
			const t = tx([PAGES, UPDATES], 'readonly');
			const updates = t.objectStore(UPDATES);
			const [metas, rows, unsent] = await Promise.all([
				request(t.objectStore(PAGES).index('scope').getAll(scope)) as Promise<PageMeta[]>,
				request(
					afterKey === undefined
						? updates.index('scope').getAll(scope)
						: updates.getAll(IDBKeyRange.lowerBound(afterKey, true))
				) as Promise<UpdateRow[]>,
				pendingRows(t, scope)
			]);
			const pending = new Set(unsent.map((row) => row.pageId));
			const byPage = new Map<string, StoredUpdate[]>();
			for (const row of rows) {
				if (row.scope !== scope) continue;
				const list = byPage.get(row.pageId) ?? [];
				list.push({ key: row.key!, update: row.update, pending: row.pending === 1 });
				byPage.set(row.pageId, list);
			}
			return metas.map((meta) => ({
				meta,
				updates: byPage.get(meta.id) ?? [],
				pending: pending.has(meta.id)
			}));
		},

		async loadPage(scope, id) {
			const t = tx([PAGES, UPDATES], 'readonly');
			const [meta, rows] = await Promise.all([
				request(t.objectStore(PAGES).get([scope, id])) as Promise<PageMeta | undefined>,
				pageRows(t.objectStore(UPDATES), scope, id)
			]);
			if (!meta) return null;
			return {
				meta,
				updates: rows.map((row) => ({
					key: row.key!,
					update: row.update,
					pending: row.pending === 1
				})),
				pending: rows.some((row) => row.pending === 1)
			};
		},

		async getStatus(scope, id) {
			const t = tx([PAGES, UPDATES], 'readonly');
			const [meta, unsent] = await Promise.all([
				request(t.objectStore(PAGES).get([scope, id])) as Promise<PageMeta | undefined>,
				pendingRows(t, scope)
			]);
			return meta ? { meta, pending: unsent.some((row) => row.pageId === id) } : null;
		},

		async listPages(scope) {
			const t = tx([PAGES], 'readonly');
			return (await request(t.objectStore(PAGES).index('scope').getAll(scope))) as PageMeta[];
		},

		async getMeta(scope, id) {
			const t = tx([PAGES], 'readonly');
			return (
				((await request(t.objectStore(PAGES).get([scope, id]))) as PageMeta | undefined) ?? null
			);
		},

		async addLocalUpdate(scope, id, update, create) {
			return write([PAGES, UPDATES], async (t) => {
				const pages = t.objectStore(PAGES);
				const meta = (await request(pages.get([scope, id]))) as PageMeta | undefined;
				let stored = false;
				if (meta ? meta.deletedAt === null && meta.access !== 'view' : !!create) {
					const now = new Date().toISOString();
					pages.put(meta ? { ...meta, updatedAt: laterTime(meta.updatedAt, now) } : create!);
					t.objectStore(UPDATES).add({ scope, pageId: id, update, pending: 1 } satisfies UpdateRow);
					stored = true;
				}
				return stored;
			});
		},

		async addRemoteUpdates(scope, id, updates, headSeq, options = {}) {
			return write([PAGES, UPDATES], async (t) => {
				const pages = t.objectStore(PAGES);
				const meta = (await request(pages.get([scope, id]))) as PageMeta | undefined;
				let result: RemoteWrite = 'gone';
				if (meta && meta.deletedAt === null) {
					if (options.afterSeq !== undefined && meta.serverSeq !== options.afterSeq) {
						result = 'skipped';
					} else {
						const store = t.objectStore(UPDATES);
						for (const update of updates) {
							store.add({ scope, pageId: id, update, pending: 0 } satisfies UpdateRow);
						}
						pages.put({
							...meta,
							...options.patch,
							remote: true,
							serverSeq: maxSeq(meta.serverSeq, headSeq),
							updatedAt: laterTime(meta.updatedAt, options.patch?.updatedAt ?? meta.updatedAt)
						});
						result = 'stored';
					}
				}
				return result;
			});
		},

		async putMeta(meta) {
			const t = tx([PAGES], 'readwrite');
			t.objectStore(PAGES).put(meta);
			await finished(t);
		},

		async putLinkMeta(meta) {
			return write([PAGES], async (t) => {
				const pages = t.objectStore(PAGES);
				const existing = (await request(pages.get([meta.scope, meta.id]))) as PageMeta | undefined;
				if (existing && !existing.link) return false;
				pages.put({ ...meta, serverSeq: existing?.serverSeq ?? meta.serverSeq });
				return true;
			});
		},

		async updateMeta(scope, id, patch) {
			return write([PAGES], async (t) => {
				const pages = t.objectStore(PAGES);
				const meta = (await request(pages.get([scope, id]))) as PageMeta | undefined;
				const next = meta ? { ...meta, ...patch, scope, id } : null;
				if (next) pages.put(next);
				return next;
			});
		},

		async removePage(scope, id) {
			return write([PAGES, UPDATES], async (t) => {
				t.objectStore(PAGES).delete([scope, id]);
				const store = t.objectStore(UPDATES);
				const keys = (await request(store.index('page').getAllKeys([scope, id]))) as number[];
				for (const key of keys) store.delete(key);
			});
		},

		async resetPage(scope, id, patch) {
			return write([PAGES, UPDATES], async (t) => {
				const pages = t.objectStore(PAGES);
				const meta = (await request(pages.get([scope, id]))) as PageMeta | undefined;
				if (meta) {
					const store = t.objectStore(UPDATES);
					const keys = (await request(store.index('page').getAllKeys([scope, id]))) as number[];
					for (const key of keys) store.delete(key);
					pages.put({ ...meta, ...patch, scope, id });
				}
			});
		},

		async pendingPageIds(scope) {
			const rows = await pendingRows(tx([UPDATES], 'readonly'), scope);
			return [...new Set(rows.map((row) => row.pageId))];
		},

		async readPending(scope, id) {
			const unsent = await pendingRows(tx([UPDATES], 'readonly'), scope);
			const rows = unsent.filter((row) => row.pageId === id);
			return { keys: rows.map((row) => row.key!), updates: rows.map((row) => row.update) };
		},

		async markPushed(scope, id, keys) {
			if (keys.length === 0) return;
			return write([UPDATES], async (t) => {
				const store = t.objectStore(UPDATES);
				const rows = await Promise.all(
					keys.map((key) => request(store.get(key)) as Promise<UpdateRow | undefined>)
				);
				for (const row of rows) {
					if (row && row.scope === scope && row.pageId === id && row.pending)
						store.put({ ...row, pending: 0 });
				}
			});
		},

		async compact(scope, id) {
			return write([UPDATES], async (t) => {
				const store = t.objectStore(UPDATES);
				const rows = await pageRows(store, scope, id);
				for (const pending of [0, 1] as const) {
					const group = rows.filter((row) => row.pending === pending);
					if (group.length < 2) continue;
					const merged = Y.mergeUpdates(group.map((row) => row.update));
					for (const row of group) store.delete(row.key!);
					store.add({ scope, pageId: id, update: merged, pending } satisfies UpdateRow);
				}
			});
		},

		async movePages(from, to, ids) {
			return write([PAGES, UPDATES], async (t) => {
				const pages = t.objectStore(PAGES);
				const store = t.objectStore(UPDATES);
				for (const id of ids) {
					const meta = (await request(pages.get([from, id]))) as PageMeta | undefined;
					if (!meta || meta.link) continue;
					const rows = await pageRows(store, from, id);
					pages.delete([from, id]);
					pages.put({
						...meta,
						scope: to,
						access: 'owner',
						remote: false,
						serverSeq: '0',
						deletedAt: null
					});
					for (const row of rows) {
						store.delete(row.key!);
						store.add({
							scope: to,
							pageId: id,
							update: row.update,
							pending: 1
						} satisfies UpdateRow);
					}
				}
			});
		},

		async deleteScope(scope) {
			return write([PAGES, UPDATES, SETTINGS], async (t) => {
				const pageKeys = await request(t.objectStore(PAGES).index('scope').getAllKeys(scope));
				for (const key of pageKeys) t.objectStore(PAGES).delete(key);
				const updateKeys = await request(t.objectStore(UPDATES).index('scope').getAllKeys(scope));
				for (const key of updateKeys) t.objectStore(UPDATES).delete(key);
				t.objectStore(SETTINGS).delete(IDBKeyRange.bound([scope, ''], [scope, '\uffff']));
			});
		},

		async getSetting<T>(scope: string, key: string) {
			const t = tx([SETTINGS], 'readonly');
			const row = (await request(t.objectStore(SETTINGS).get([scope, key]))) as
				| { value: T }
				| undefined;
			return row?.value;
		},

		async putSetting(scope, key, value) {
			const t = tx([SETTINGS], 'readwrite');
			t.objectStore(SETTINGS).put({ scope, key, value });
			await finished(t);
		}
	};
}

/**
 * The same store in memory. Tests share one between several workspaces to act as tabs; the
 * app falls back to it when the browser keeps nothing.
 */
export function createMemoryStore(options: { durable?: boolean } = {}): LocalStore {
	const metas = new Map<string, PageMeta>();
	const rows = new Map<number, UpdateRow>();
	const settings = new Map<string, unknown>();
	let nextKey = 1;
	const pageKey = (scope: string, id: string) => JSON.stringify([scope, id]);
	const pageRows = (scope: string, id: string) =>
		[...rows.values()].filter((row) => row.scope === scope && row.pageId === id);
	const copy = <T>(value: T): T => structuredClone(value);
	// Act like IndexedDB: everything happens after the caller's current task step.
	const later = () => Promise.resolve();
	const add = (row: UpdateRow) => {
		const key = nextKey++;
		rows.set(key, { ...row, key });
	};

	return {
		durable: options.durable ?? true,

		async loadScope(scope, afterKey = 0) {
			await later();
			return [...metas.values()]
				.filter((meta) => meta.scope === scope)
				.map((meta) => {
					const all = pageRows(scope, meta.id);
					return {
						meta: copy(meta),
						updates: all
							.filter((row) => row.key! > afterKey)
							.map((row) => ({ key: row.key!, update: row.update, pending: row.pending === 1 })),
						pending: all.some((row) => row.pending === 1)
					};
				});
		},

		async loadPage(scope, id) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			if (!meta) return null;
			return {
				meta: copy(meta),
				updates: pageRows(scope, id).map((row) => ({
					key: row.key!,
					update: row.update,
					pending: row.pending === 1
				})),
				pending: pageRows(scope, id).some((row) => row.pending === 1)
			};
		},

		async getStatus(scope, id) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			if (!meta) return null;
			return { meta: copy(meta), pending: pageRows(scope, id).some((row) => row.pending === 1) };
		},

		async listPages(scope) {
			await later();
			return [...metas.values()].filter((meta) => meta.scope === scope).map(copy);
		},

		async getMeta(scope, id) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			return meta ? copy(meta) : null;
		},

		async addLocalUpdate(scope, id, update, create) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			if (meta ? meta.deletedAt !== null || meta.access === 'view' : !create) return false;
			const now = new Date().toISOString();
			metas.set(
				pageKey(scope, id),
				meta ? { ...meta, updatedAt: laterTime(meta.updatedAt, now) } : copy(create!)
			);
			add({ scope, pageId: id, update, pending: 1 });
			return true;
		},

		async addRemoteUpdates(scope, id, updates, headSeq, options = {}) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			if (!meta || meta.deletedAt !== null) return 'gone';
			if (options.afterSeq !== undefined && meta.serverSeq !== options.afterSeq) return 'skipped';
			for (const update of updates) add({ scope, pageId: id, update, pending: 0 });
			metas.set(pageKey(scope, id), {
				...meta,
				...options.patch,
				remote: true,
				serverSeq: maxSeq(meta.serverSeq, headSeq),
				updatedAt: laterTime(meta.updatedAt, options.patch?.updatedAt ?? meta.updatedAt)
			});
			return 'stored';
		},

		async putMeta(meta) {
			await later();
			metas.set(pageKey(meta.scope, meta.id), copy(meta));
		},

		async putLinkMeta(meta) {
			await later();
			const existing = metas.get(pageKey(meta.scope, meta.id));
			if (existing && !existing.link) return false;
			metas.set(
				pageKey(meta.scope, meta.id),
				copy({ ...meta, serverSeq: existing?.serverSeq ?? meta.serverSeq })
			);
			return true;
		},

		async updateMeta(scope, id, patch) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			if (!meta) return null;
			const next = { ...meta, ...patch, scope, id };
			metas.set(pageKey(scope, id), next);
			return copy(next);
		},

		async removePage(scope, id) {
			await later();
			metas.delete(pageKey(scope, id));
			for (const row of pageRows(scope, id)) rows.delete(row.key!);
		},

		async resetPage(scope, id, patch) {
			await later();
			const meta = metas.get(pageKey(scope, id));
			if (!meta) return;
			for (const row of pageRows(scope, id)) rows.delete(row.key!);
			metas.set(pageKey(scope, id), { ...meta, ...patch, scope, id });
		},

		async pendingPageIds(scope) {
			await later();
			return [
				...new Set(
					[...rows.values()]
						.filter((row) => row.scope === scope && row.pending === 1)
						.map((row) => row.pageId)
				)
			];
		},

		async readPending(scope, id) {
			await later();
			const pending = pageRows(scope, id).filter((row) => row.pending === 1);
			return { keys: pending.map((row) => row.key!), updates: pending.map((row) => row.update) };
		},

		async markPushed(scope, id, keys) {
			await later();
			for (const key of keys) {
				const row = rows.get(key);
				if (row && row.scope === scope && row.pageId === id) row.pending = 0;
			}
		},

		async compact(scope, id) {
			await later();
			const all = pageRows(scope, id);
			for (const pending of [0, 1] as const) {
				const group = all.filter((row) => row.pending === pending);
				if (group.length < 2) continue;
				const merged = Y.mergeUpdates(group.map((row) => row.update));
				for (const row of group) rows.delete(row.key!);
				add({ scope, pageId: id, update: merged, pending });
			}
		},

		async movePages(from, to, ids) {
			await later();
			for (const id of ids) {
				const meta = metas.get(pageKey(from, id));
				if (!meta || meta.link) continue;
				metas.delete(pageKey(from, id));
				metas.set(pageKey(to, id), {
					...meta,
					scope: to,
					access: 'owner',
					remote: false,
					serverSeq: '0',
					deletedAt: null
				});
				for (const row of pageRows(from, id)) {
					rows.delete(row.key!);
					add({ scope: to, pageId: id, update: row.update, pending: 1 });
				}
			}
		},

		async deleteScope(scope) {
			await later();
			for (const [key, meta] of metas) if (meta.scope === scope) metas.delete(key);
			for (const [key, row] of rows) if (row.scope === scope) rows.delete(key);
			for (const key of settings.keys()) if (JSON.parse(key)[0] === scope) settings.delete(key);
		},

		async getSetting<T>(scope: string, key: string) {
			await later();
			const value = settings.get(JSON.stringify([scope, key]));
			return value === undefined ? undefined : (copy(value) as T);
		},

		async putSetting(scope, key, value) {
			await later();
			settings.set(JSON.stringify([scope, key]), copy(value));
		}
	};
}

/**
 * A store usable at once while the real one opens, so the app renders and accepts typing
 * before IndexedDB is ready. Every call waits for the opened store. When opening fails, the
 * call fails, and the next call tries to open it again.
 */
export function deferredStore(
	open: () => Promise<LocalStore>
): LocalStore & { ready(): Promise<LocalStore> } {
	let opened: LocalStore | null = null;
	let opening: Promise<LocalStore> | null = null;
	const ready = () => {
		if (opened) return Promise.resolve(opened);
		opening ??= open().then(
			(store) => (opened = store),
			(error) => {
				opening = null;
				throw error;
			}
		);
		return opening;
	};
	const call =
		<K extends keyof LocalStore>(name: K) =>
		async (...args: unknown[]) => {
			const store = await ready();
			return (store[name] as (...values: unknown[]) => unknown)(...args);
		};
	return {
		ready,
		get durable() {
			return opened?.durable ?? true;
		},
		loadScope: call('loadScope'),
		loadPage: call('loadPage'),
		listPages: call('listPages'),
		getMeta: call('getMeta'),
		getStatus: call('getStatus'),
		addLocalUpdate: call('addLocalUpdate'),
		addRemoteUpdates: call('addRemoteUpdates'),
		putMeta: call('putMeta'),
		putLinkMeta: call('putLinkMeta'),
		updateMeta: call('updateMeta'),
		removePage: call('removePage'),
		resetPage: call('resetPage'),
		pendingPageIds: call('pendingPageIds'),
		readPending: call('readPending'),
		markPushed: call('markPushed'),
		compact: call('compact'),
		movePages: call('movePages'),
		deleteScope: call('deleteScope'),
		getSetting: call('getSetting'),
		putSetting: call('putSetting')
	} as LocalStore & { ready(): Promise<LocalStore> };
}
