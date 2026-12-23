import * as Y from 'yjs';
import { fromBase64, toBase64 } from './doc';
import {
	FOLDERS_KEY,
	folderLock,
	mergeRemote,
	pendingFolders,
	pendingPlacements,
	readFolderState,
	toRemoteFolder,
	toRemotePlacement,
	type RemoteFolder,
	type RemotePlacement
} from './folders';
import type { LocalStore, PageAccess, PageLink, PageMeta } from './local-store';
import type { Locks } from './locks';
import type { TabBus, TabMessage } from './tab-bus';

/**
 * Keeps one account's pages on this device in step with the server.
 *
 * The device log in IndexedDB is the source every tab edits; sync only moves Yjs updates
 * between it and the server, so it never decides between two versions of a text. The server
 * decides who may see a page: a page that is deleted, or whose share was revoked, is removed
 * from the device on the next sync, together with any edits it had not sent. While offline a
 * revoked page stays readable here; that is accepted.
 *
 * A full pass (`syncAll`) holds the account's lock, shared by every tab, from reading the
 * server's lists to applying them, so passes in different tabs run one after another and a
 * revoke and a later re-grant are applied in the order they were seen. Sending one page's edits
 * (`pushPage`) and fetching one page (`pullPage`) take only that page's lock, so a live page
 * never waits for a whole pass. Every step is safe to repeat: updates are idempotent, the page
 * log position only moves forward, and a stored update needs its page record to exist.
 */

export interface FeedPage {
	id: string;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
	head_seq: string;
}

export interface SharedFeedPage {
	id: string;
	role: 'view' | 'edit';
	created_at: string;
	updated_at: string;
	head_seq: string;
}

export interface DocResponse {
	role: PageAccess;
	head_seq: string;
	snapshot: string | null;
	updates: Array<{ seq: string; update: string }>;
}

export interface PushBody {
	update: string;
	client_id: number;
	/** The first push of a page this device created creates it on the server. */
	create?: boolean;
	created_at?: string;
}

export interface DocApi {
	getDoc(pageId: string, sinceSeq: string, signal?: AbortSignal): Promise<DocResponse>;
	pushDoc(pageId: string, body: PushBody, signal?: AbortSignal): Promise<{ seq: string }>;
}

export interface AccountApi extends DocApi {
	feed(since: string | null, signal?: AbortSignal): Promise<{ pages: FeedPage[]; cursor: string }>;
	shared(signal?: AbortSignal): Promise<{ pages: SharedFeedPage[] }>;
	deletePage(pageId: string, signal?: AbortSignal): Promise<{ deleted: boolean }>;
	/** The account's folders and filing (issue #52); optional so older test fakes still work. */
	listFolders?(
		since: string | null,
		signal?: AbortSignal
	): Promise<{ folders: RemoteFolder[]; placements: RemotePlacement[] }>;
	putFolder?(
		body: ReturnType<typeof toRemoteFolder> | ReturnType<typeof toRemotePlacement>,
		signal?: AbortSignal
	): Promise<unknown>;
}

export interface SyncState {
	running: boolean;
	error: unknown;
	/** The API no longer serves this version of the app. */
	updateRequired: boolean;
	lastSyncedAt: number | null;
	/**
	 * Pages the server refused as too large to store. They stay on this device and keep their
	 * edits; every other page goes on syncing.
	 */
	oversized: string[];
}

export interface AccountSyncOptions {
	scope: string;
	store: LocalStore;
	bus: TabBus;
	tabId: string;
	locks: Locks;
	/** The account's API, or null for a signed-out device, which syncs only public-link pages. */
	api: AccountApi | null;
	linkApi(link: PageLink): DocApi;
	/** Delivers a message to this tab's own workspace; the bus never echoes to its sender. */
	deliver(message: TabMessage): void;
	/** Called with a 401, so the app can end the session. */
	onUnauthorized?(error: unknown): void;
	now?: () => number;
	isOnline?: () => boolean;
	/** When any tab last finished a full pass for this account, to skip a redundant one. */
	lastPass?: { read(): number | null; write(at: number): void };
	setTimer?: (callback: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

/** Leaves headroom under the Worker's 4 MiB update limit for base64 and JSON. */
const MAX_PUSH_BYTES = 3 * 1024 * 1024;
const PUSH_DELAY_MS = 150;
const PUSH_MAX_DELAY_MS = 600;
const PULL_DELAY_MS = 250;
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
const FEED_CURSOR = 'feedCursor';
/**
 * Pages fetched at once in a full pass. A device that was away a while has many pages to
 * fetch, and one request at a time made it wait for every round trip in turn.
 */
const PULL_CONCURRENCY = 6;

interface PagePull {
	id: string;
	/** When the server says the page last changed, so the page list can order it. */
	updatedAt: string;
	/** A page new to this device, shown once its text is here. */
	isNew: boolean;
}

/** A tab message before sync stamps it with its account and sender. */
type Announcement = TabMessage extends infer Message
	? Message extends TabMessage
		? Omit<Message, 'scope' | 'from'>
		: never
	: never;

export class AccountSync {
	readonly scope: string;
	state: SyncState = {
		running: false,
		error: null,
		updateRequired: false,
		lastSyncedAt: null,
		oversized: []
	};

	private readonly options: AccountSyncOptions;
	private readonly from: string;
	private readonly clientId = Math.floor(Math.random() * 0x7fffffff);
	private readonly listeners = new Set<() => void>();
	private readonly controller = new AbortController();
	private stopped = false;
	private periodMs = 0;
	private periodTimer: unknown = null;
	private syncTimer: unknown = null;
	private syncQueued: Promise<void> | null = null;
	private syncNext: Promise<void> | null = null;
	private retries = 0;
	private readonly pushTimers = new Map<string, { timer: unknown; deadline: unknown }>();
	private readonly pullTimers = new Map<string, unknown>();
	private readonly unsubscribe: () => void;

	constructor(options: AccountSyncOptions) {
		this.options = options;
		this.scope = options.scope;
		this.from = `${options.tabId}:sync`;
		this.unsubscribe = options.bus.subscribe((message) => {
			if (message.scope === this.scope && message.type === 'sync') this.requestSync();
		});
	}

	subscribe(listener: () => void) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private setState(patch: Partial<SyncState>) {
		this.state = { ...this.state, ...patch };
		for (const listener of this.listeners) listener();
	}

	private get signal() {
		return this.controller.signal;
	}

	private online() {
		return this.options.isOnline?.() ?? true;
	}

	private announce(message: Announcement) {
		const full = { ...message, scope: this.scope, from: this.from } as TabMessage;
		this.options.bus.post(full);
		this.options.deliver(full);
	}

	// ---------------------------------------------------------------------------------------
	// Scheduling

	/** Runs a full pass now and then every `periodMs`, skipping one another tab just ran. */
	start(periodMs: number) {
		this.periodMs = periodMs;
		this.restartPeriod();
		this.requestSync(0);
	}

	setPeriod(periodMs: number) {
		if (periodMs === this.periodMs) return;
		this.periodMs = periodMs;
		this.restartPeriod();
	}

	private restartPeriod() {
		if (this.periodTimer !== null) this.clearTimer(this.periodTimer);
		this.periodTimer = null;
		if (this.stopped || this.periodMs <= 0) return;
		const tick = () => {
			this.periodTimer = this.setTimer(tick, this.periodMs);
			const last = this.options.lastPass?.read() ?? null;
			const now = this.options.now?.() ?? Date.now();
			if (last !== null && now - last < this.periodMs / 2) return;
			this.requestSync(0);
		};
		this.periodTimer = this.setTimer(tick, this.periodMs);
	}

	/** Asks for a full pass soon. Passes requested while one runs collapse into one more. */
	requestSync(delayMs = 300) {
		if (this.stopped) return;
		if (this.syncTimer !== null) this.clearTimer(this.syncTimer);
		this.syncTimer = this.setTimer(() => {
			this.syncTimer = null;
			void this.runQueuedSync();
		}, delayMs);
	}

	/** A full pass now, waiting for it. */
	async syncNow() {
		await this.runQueuedSync();
		return this.state;
	}

	private runQueuedSync(): Promise<void> {
		if (this.syncQueued) {
			this.syncNext ??= this.syncQueued.then(() => {
				this.syncNext = null;
				return this.runQueuedSync();
			});
			return this.syncNext;
		}
		const run = (async () => {
			if (!this.online() || this.stopped) return;
			try {
				await this.syncAll();
				this.retries = 0;
			} catch (error) {
				if (this.stopped || isAbort(error)) return;
				this.handleError(error);
				if (!this.state.updateRequired && status(error) !== 401) {
					const delay = RETRY_DELAYS_MS[Math.min(this.retries, RETRY_DELAYS_MS.length - 1)]!;
					this.retries += 1;
					this.requestSync(delay);
				}
			}
		})().finally(() => {
			if (this.syncQueued === run) this.syncQueued = null;
		});
		this.syncQueued = run;
		return run;
	}

	/** Sends a page's edits soon; a burst of typing is sent within `PUSH_MAX_DELAY_MS`. */
	requestPush(pageId: string) {
		if (this.stopped) return;
		const existing = this.pushTimers.get(pageId);
		const fire = () => {
			const timers = this.pushTimers.get(pageId);
			if (timers) {
				this.clearTimer(timers.timer);
				this.clearTimer(timers.deadline);
			}
			this.pushTimers.delete(pageId);
			if (!this.online()) return;
			void this.pushPage(pageId).catch((error) => {
				if (this.stopped || isAbort(error)) return;
				this.handleError(error);
				this.requestSync(RETRY_DELAYS_MS[0]);
			});
		};
		if (existing) {
			this.clearTimer(existing.timer);
			existing.timer = this.setTimer(fire, PUSH_DELAY_MS);
			return;
		}
		this.pushTimers.set(pageId, {
			timer: this.setTimer(fire, PUSH_DELAY_MS),
			deadline: this.setTimer(fire, PUSH_MAX_DELAY_MS)
		});
	}

	/** Fetches a page's new server updates soon. */
	requestPull(pageId: string) {
		if (this.stopped || this.pullTimers.has(pageId)) return;
		this.pullTimers.set(
			pageId,
			this.setTimer(() => {
				this.pullTimers.delete(pageId);
				if (!this.online()) return;
				void this.pullPage(pageId).catch((error) => {
					if (this.stopped || isAbort(error)) return;
					this.handleError(error);
				});
			}, PULL_DELAY_MS)
		);
	}

	/**
	 * A request to the server just worked, so an error from an earlier request no longer
	 * describes the connection. Update required stays until a full pass clears it.
	 */
	private clearStaleError() {
		if (this.state.error !== null && !this.state.updateRequired) this.setState({ error: null });
	}

	private setOversized(pageId: string, oversized: boolean) {
		const listed = this.state.oversized.includes(pageId);
		if (listed === oversized) return;
		this.setState({
			oversized: oversized
				? [...this.state.oversized, pageId]
				: this.state.oversized.filter((id) => id !== pageId)
		});
	}

	private handleError(error: unknown) {
		if (status(error) === 401) this.options.onUnauthorized?.(error);
		this.setState({ error, updateRequired: status(error) === 426 });
	}

	stop() {
		this.stopped = true;
		this.controller.abort();
		this.unsubscribe();
		for (const handle of [this.periodTimer, this.syncTimer])
			if (handle !== null) this.clearTimer(handle);
		for (const timers of this.pushTimers.values()) {
			this.clearTimer(timers.timer);
			this.clearTimer(timers.deadline);
		}
		for (const timer of this.pullTimers.values()) this.clearTimer(timer);
		this.pushTimers.clear();
		this.pullTimers.clear();
		this.listeners.clear();
	}

	private setTimer(callback: () => void, ms: number) {
		return (this.options.setTimer ?? ((fn, delay) => setTimeout(fn, delay)))(callback, ms);
	}

	private clearTimer(handle: unknown) {
		(this.options.clearTimer ?? ((value) => clearTimeout(value as ReturnType<typeof setTimeout>)))(
			handle
		);
	}

	// ---------------------------------------------------------------------------------------
	// The full pass

	async syncAll() {
		const { store, api, locks } = this.options;
		this.setState({ running: true });
		try {
			await locks.run(`blank-sync:${this.scope}`, async () => {
				await this.sendDeletes(api);
				if (api) {
					for (const id of await store.pendingPageIds(this.scope)) await this.pushPage(id);
					await this.pullOwned(api);
					await this.pullShared(api);
				}
				for (const meta of await store.listPages(this.scope)) {
					if (!meta.link || meta.deletedAt !== null) continue;
					if (meta.link.role === 'edit') await this.pushPage(meta.id);
					await this.pullPage(meta.id);
				}
			});
			if (api) await this.syncFolders(api);
			const now = this.options.now?.() ?? Date.now();
			this.options.lastPass?.write(now);
			this.setState({ running: false, error: null, updateRequired: false, lastSyncedAt: now });
		} catch (error) {
			this.setState({ running: false });
			throw error;
		}
	}

	/**
	 * Sends this device's folder changes and merges the server's (issue #52). Folders are a
	 * view of the pages, so a failure here never stops pages from syncing; what was not sent
	 * stays pending for the next pass.
	 */
	private async syncFolders(api: AccountApi) {
		if (!api.listFolders || !api.putFolder) return;
		const { store, locks } = this.options;
		try {
			const sent = readFolderState(await store.getSetting<unknown>(this.scope, FOLDERS_KEY));
			for (const folder of pendingFolders(sent)) {
				await api.putFolder(toRemoteFolder(folder), this.signal);
			}
			for (const placement of pendingPlacements(sent)) {
				await api.putFolder(toRemotePlacement(placement), this.signal);
			}
			const remote = await api.listFolders(sent.cursor, this.signal);
			if (!Array.isArray(remote?.folders) || !Array.isArray(remote?.placements)) return;
			const changed = await locks.run(folderLock(this.scope), async () => {
				// What another tab saved meanwhile is kept: a newer local change wins the merge.
				const latest = readFolderState(await store.getSetting<unknown>(this.scope, FOLDERS_KEY));
				const merged = mergeRemote(latest, remote);
				if (JSON.stringify(merged) === JSON.stringify(latest)) return false;
				await store.putSetting(this.scope, FOLDERS_KEY, merged);
				return true;
			});
			if (changed) this.announce({ type: 'folders' });
		} catch (error) {
			if (status(error) === 401) throw error;
			console.warn('Could not sync folders.', error);
		}
	}

	/**
	 * Deletes pages the user deleted here. Holding the page's push lock lets a push that may
	 * be creating the page finish first, so the server never keeps a page deleted here.
	 */
	private async sendDeletes(api: AccountApi | null) {
		const { store, locks } = this.options;
		for (const listed of await store.listPages(this.scope)) {
			if (listed.deletedAt === null) continue;
			await locks.run(`blank-push:${this.scope}:${listed.id}`, async () => {
				const meta = await store.getMeta(this.scope, listed.id);
				if (!meta || meta.deletedAt === null) return;
				if (api && meta.access === 'owner' && !meta.link) {
					await api.deletePage(meta.id, this.signal);
				}
				await this.remove(meta.id);
			});
		}
	}

	/** The account's own pages that changed since the last pass. */
	private async pullOwned(api: AccountApi) {
		const { store } = this.options;
		const cursor = (await store.getSetting<string>(this.scope, FEED_CURSOR)) ?? null;
		const feed = await api.feed(cursor, this.signal);
		if (!Array.isArray(feed?.pages) || typeof feed.cursor !== 'string') {
			throw new Error('The server sent an invalid page list. Try again later.');
		}
		const local = new Map((await store.listPages(this.scope)).map((meta) => [meta.id, meta]));
		const pulls: PagePull[] = [];
		for (const row of feed.pages) {
			const meta = local.get(row.id);
			if (row.deleted_at !== null) {
				// Deleting wins: every device drops the page, with any edits it had not sent.
				if (meta) await this.remove(row.id);
				continue;
			}
			if (!meta) {
				await store.putMeta({
					scope: this.scope,
					id: row.id,
					access: 'owner',
					createdAt: row.created_at,
					updatedAt: row.updated_at,
					deletedAt: null,
					remote: true,
					serverSeq: '0'
				});
				pulls.push({ id: row.id, updatedAt: row.updated_at, isNew: true });
				continue;
			}
			if (meta.deletedAt !== null) continue;
			if (meta.access !== 'owner' || meta.link) {
				// The account's own page, opened earlier through a share or a public URL.
				await store.updateMeta(this.scope, row.id, { access: 'owner', link: undefined });
				this.announce({ type: 'page', pageId: row.id });
			}
			if (BigInt(row.head_seq) > BigInt(meta.serverSeq)) {
				pulls.push({ id: row.id, updatedAt: row.updated_at, isNew: false });
			}
		}
		await this.pullPages(pulls);
		await store.putSetting(this.scope, FEED_CURSOR, feed.cursor);
	}

	/**
	 * Pages shared with the account. The server's list is the whole truth: a cached shared page
	 * missing from it was revoked or deleted and is removed here.
	 */
	private async pullShared(api: AccountApi) {
		const { store } = this.options;
		const shared = await api.shared(this.signal);
		if (!Array.isArray(shared?.pages)) {
			throw new Error('The server sent an invalid list of shared pages. Try again later.');
		}
		const granted = new Map(shared.pages.map((page) => [page.id, page]));
		const local = new Map((await store.listPages(this.scope)).map((meta) => [meta.id, meta]));
		for (const meta of local.values()) {
			if (meta.access === 'owner' || meta.link) continue;
			if (!granted.has(meta.id)) await this.remove(meta.id);
		}
		const pulls: PagePull[] = [];
		for (const row of shared.pages) {
			const meta = local.get(row.id);
			if (!meta) {
				await store.putMeta({
					scope: this.scope,
					id: row.id,
					access: row.role,
					createdAt: row.created_at,
					updatedAt: row.updated_at,
					deletedAt: null,
					remote: true,
					serverSeq: '0'
				});
				pulls.push({ id: row.id, updatedAt: row.updated_at, isNew: true });
				continue;
			}
			if (meta.access === 'owner') continue;
			if (meta.link) {
				await store.updateMeta(this.scope, row.id, { link: undefined });
				this.announce({ type: 'page', pageId: row.id });
			}
			if (meta.access !== row.role) {
				await this.changeAccess(meta, row.role);
				continue;
			}
			if (BigInt(row.head_seq) > BigInt(meta.serverSeq)) {
				pulls.push({ id: row.id, updatedAt: row.updated_at, isNew: false });
			}
		}
		await this.pullPages(pulls);
	}

	/**
	 * Fetches pages a few at a time, the most recently changed first, so the top of the page
	 * list fills in first. A new page is shown once its text is stored, never as an empty page
	 * that fills in later, and every fetched page takes the server's time of its last change, so
	 * the list keeps the order the other devices see. The first failure is thrown once every
	 * fetch has settled.
	 */
	private async pullPages(pulls: PagePull[]) {
		const queue = [...pulls].sort((left, right) =>
			left.updatedAt === right.updatedAt
				? left.id.localeCompare(right.id)
				: left.updatedAt < right.updatedAt
					? 1
					: -1
		);
		const failures: unknown[] = [];
		const worker = async () => {
			for (let next = queue.shift(); next; next = queue.shift()) {
				const pull = next;
				try {
					await this.pullPage(pull.id, { updatedAt: pull.updatedAt });
				} catch (error) {
					failures.push(error);
				} finally {
					if (pull.isNew) this.announce({ type: 'page', pageId: pull.id });
				}
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(PULL_CONCURRENCY, queue.length) }, () => worker())
		);
		if (failures.length > 0) throw failures[0];
	}

	/**
	 * Applies a new role. Losing edit access drops the edits the server can no longer take and
	 * loads the page again, so the view-only copy shows exactly the server's text.
	 */
	private async changeAccess(meta: PageMeta, role: PageAccess) {
		const { store } = this.options;
		if (role === 'view') {
			await store.resetPage(this.scope, meta.id, { access: 'view', serverSeq: '0' });
			this.announce({ type: 'reset', pageId: meta.id });
		} else {
			await store.updateMeta(this.scope, meta.id, { access: role });
			this.announce({ type: 'page', pageId: meta.id });
		}
		await this.pullPage(meta.id);
	}

	private async remove(pageId: string) {
		await this.options.store.removePage(this.scope, pageId);
		this.announce({ type: 'page', pageId });
	}

	private docApi(meta: PageMeta): DocApi | null {
		if (meta.link) return this.options.linkApi(meta.link);
		return this.options.api;
	}

	// ---------------------------------------------------------------------------------------
	// One page

	/** Sends a page's unsent edits. A page this device created is created by its first push. */
	async pushPage(pageId: string) {
		const { store, locks } = this.options;
		await locks.run(`blank-push:${this.scope}:${pageId}`, async () => {
			const meta = await store.getMeta(this.scope, pageId);
			if (!meta || meta.deletedAt !== null || meta.access === 'view') return;
			if (meta.link && meta.link.role !== 'edit') return;
			const api = this.docApi(meta);
			if (!api) return;
			const pending = await store.readPending(this.scope, pageId);
			if (pending.keys.length === 0) return;
			let remote = meta.remote;
			for (const batch of batches(pending.keys, pending.updates)) {
				const create = !remote && meta.access === 'owner' && !meta.link;
				let seq: string;
				try {
					({ seq } = await api.pushDoc(
						pageId,
						{
							update: toBase64(batch.update),
							client_id: this.clientId,
							...(create ? { create: true, created_at: meta.createdAt } : {})
						},
						this.signal
					));
				} catch (error) {
					if (status(error) === 404) {
						await this.remove(pageId);
						return;
					}
					if (status(error) === 403) {
						// Edit access was taken away; the next pass loads the page as it is now.
						this.requestSync(0);
						return;
					}
					if (status(error) === 413) {
						// The server will not store this page as it is. Its edits stay on the device,
						// and the rest of the account keeps syncing.
						this.setOversized(pageId, true);
						return;
					}
					throw error;
				}
				await store.markPushed(this.scope, pageId, batch.keys);
				remote = true;
				// When the server's log was exactly at our position, this update is the next entry
				// and the device now holds everything up to it.
				await store.addRemoteUpdates(this.scope, pageId, [], seq, {
					afterSeq: (BigInt(seq) - 1n).toString(),
					patch: { remote: true }
				});
				if (!meta.remote) await store.updateMeta(this.scope, pageId, { remote: true });
			}
			this.setOversized(pageId, false);
			this.clearStaleError();
			this.announce({ type: 'page', pageId });
		});
	}

	/** Fetches what the server has for a page beyond the device's log position. */
	async pullPage(pageId: string, options: { updatedAt?: string } = {}) {
		const { store, locks } = this.options;
		await locks.run(`blank-pull:${this.scope}:${pageId}`, async () => {
			for (let attempt = 0; attempt < 3; attempt += 1) {
				const meta = await store.getMeta(this.scope, pageId);
				if (!meta || meta.deletedAt !== null) return;
				if (!meta.remote && meta.access === 'owner' && !meta.link) return;
				const api = this.docApi(meta);
				if (!api) return;
				let doc: DocResponse;
				try {
					doc = await api.getDoc(pageId, meta.serverSeq, this.signal);
				} catch (error) {
					if (status(error) === 404) {
						await this.remove(pageId);
						return;
					}
					if (status(error) === 409 && meta.serverSeq !== '0') {
						// The server's log is behind this device (it was restored): read it whole.
						await store.updateMeta(this.scope, pageId, { serverSeq: '0' });
						continue;
					}
					throw error;
				}
				if (
					!meta.link &&
					meta.access !== 'owner' &&
					doc.role !== meta.access &&
					doc.role !== 'owner'
				) {
					await this.changeAccessInPull(meta, doc.role);
					if (doc.role === 'view') continue;
				}
				const updates = [
					...(doc.snapshot ? [doc.snapshot] : []),
					...doc.updates.map((entry) => entry.update)
				].map(fromBase64);
				this.clearStaleError();
				if (updates.length === 0 && doc.head_seq === meta.serverSeq) return;
				const result = await store.addRemoteUpdates(
					this.scope,
					pageId,
					updates,
					doc.head_seq,
					options.updatedAt ? { patch: { updatedAt: options.updatedAt } } : {}
				);
				if (result === 'stored' && updates.length > 0) {
					this.announce({
						type: 'update',
						pageId,
						update: updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates)
					});
				}
				return;
			}
		});
	}

	private async changeAccessInPull(meta: PageMeta, role: PageAccess) {
		const { store } = this.options;
		if (role === 'view') {
			await store.resetPage(this.scope, meta.id, { access: 'view', serverSeq: '0' });
			this.announce({ type: 'reset', pageId: meta.id });
		} else {
			await store.updateMeta(this.scope, meta.id, { access: role });
			this.announce({ type: 'page', pageId: meta.id });
		}
	}

	/**
	 * Stores an update the live room relayed, once, and only right after the device's log
	 * position; anything else is fetched in order instead.
	 */
	async storeLiveUpdate(pageId: string, seq: string, update: Uint8Array) {
		const result = await this.options.store.addRemoteUpdates(this.scope, pageId, [update], seq, {
			afterSeq: (BigInt(seq) - 1n).toString()
		});
		if (result === 'stored') this.announce({ type: 'update', pageId, update });
		else if (result === 'skipped') this.requestPull(pageId);
		return result;
	}
}

function batches(keys: number[], updates: Uint8Array[]) {
	const result: Array<{ keys: number[]; update: Uint8Array }> = [];
	let current: { keys: number[]; updates: Uint8Array[]; bytes: number } = {
		keys: [],
		updates: [],
		bytes: 0
	};
	const close = () => {
		if (current.keys.length === 0) return;
		result.push({
			keys: current.keys,
			update: current.updates.length === 1 ? current.updates[0]! : Y.mergeUpdates(current.updates)
		});
		current = { keys: [], updates: [], bytes: 0 };
	};
	updates.forEach((update, index) => {
		if (current.bytes + update.byteLength > MAX_PUSH_BYTES) close();
		current.keys.push(keys[index]!);
		current.updates.push(update);
		current.bytes += update.byteLength;
	});
	close();
	return result;
}

export function status(error: unknown): number | null {
	return error &&
		typeof error === 'object' &&
		typeof (error as { status?: unknown }).status === 'number'
		? (error as { status: number }).status
		: null;
}

function isAbort(error: unknown) {
	return error instanceof DOMException && error.name === 'AbortError';
}
