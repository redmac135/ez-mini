import * as Y from 'yjs';
import { readPageText } from './doc';
import type { LocalStore, PageLink, PageMeta } from './local-store';
import type { Locks } from './locks';
import { AccountSync, type AccountApi, type DocApi, type SyncState } from './sync';
import type { TabBus } from './tab-bus';
import { Workspace } from './workspace';

/**
 * Everything Blank keeps on this device, as one tab sees it: the pages of the account on
 * screen (a Workspace) and a sync for every account signed in on the device, so pages of an
 * account that is not on screen keep reaching the server too. A signed-out device has an
 * `anonymous` scope that stays on the device, except pages opened through a public URL.
 */

export const ANONYMOUS_SCOPE = 'anonymous';

export interface DeviceAccount {
	userId: string;
	sessionId: string;
}

export interface BlankDeviceOptions {
	tabId: string;
	store: LocalStore;
	bus: TabBus;
	locks: Locks;
	accountApi(sessionId: string): AccountApi;
	linkApi(link: PageLink): DocApi;
	isOnline(): boolean;
	/** Where tabs record when an account last finished a full pass. */
	lastPass?(scope: string): { read(): number | null; write(at: number): void };
	onUnauthorized?(scope: string, error: unknown): void;
	/** A page the shown workspace held is gone. */
	onGone?(scope: string, pageId: string): void;
	/** The person just edited a page in this tab: the Yjs update, before it is stored. */
	onLocalUpdate?(scope: string, pageId: string, update: Uint8Array): void;
	/** Sync state of some account changed. */
	onSyncChange?(): void;
}

/** How often each kind of account runs a full pass while nothing else asks for one. */
export const SHOWN_ACCOUNT_PERIOD_MS = 30_000;
export const OTHER_ACCOUNT_PERIOD_MS = 120_000;

interface SyncEntry {
	sync: AccountSync;
	sessionId: string | null;
	unsubscribe: () => void;
}

export class BlankDevice {
	workspace: Workspace;
	private readonly options: BlankDeviceOptions;
	private readonly syncs = new Map<string, SyncEntry>();
	private accounts: DeviceAccount[] = [];

	constructor(options: BlankDeviceOptions, scope = ANONYMOUS_SCOPE) {
		this.options = options;
		this.workspace = this.createWorkspace(scope);
		this.reconcileSyncs();
	}

	get scope() {
		return this.workspace.scope;
	}

	get store() {
		return this.options.store;
	}

	private createWorkspace(scope: string) {
		return new Workspace({
			scope,
			store: this.options.store,
			bus: this.options.bus,
			tabId: this.options.tabId,
			onGone: (pageId) => this.options.onGone?.(scope, pageId),
			onLocalUpdate: (pageId, update) => this.options.onLocalUpdate?.(scope, pageId, update),
			onFoldersChanged: () => this.syncs.get(scope)?.sync.requestSync(),
			locks: this.options.locks,
			onStored: (pageId) => this.syncs.get(scope)?.sync.requestPush(pageId)
		});
	}

	/** Shows another account, or the signed-out pages. Returns the new workspace, hydrating. */
	show(scope: string): Workspace {
		if (scope !== this.workspace.scope) {
			const previous = this.workspace;
			this.workspace = this.createWorkspace(scope);
			void previous.flush().finally(() => previous.destroy());
			this.reconcileSyncs();
		}
		void this.workspace.hydrate();
		return this.workspace;
	}

	/** The accounts signed in on this device. Each keeps syncing while signed in. */
	setAccounts(accounts: DeviceAccount[]) {
		this.accounts = accounts.map((account) => ({ ...account }));
		this.reconcileSyncs();
	}

	private reconcileSyncs() {
		const wanted = new Map<string, string | null>();
		for (const account of this.accounts) wanted.set(account.userId, account.sessionId);
		// Signed out, the device still syncs pages opened through public URLs.
		if (this.scope === ANONYMOUS_SCOPE) wanted.set(ANONYMOUS_SCOPE, null);
		for (const [scope, entry] of this.syncs) {
			if (wanted.get(scope) === entry.sessionId && wanted.has(scope)) continue;
			entry.unsubscribe();
			entry.sync.stop();
			this.syncs.delete(scope);
		}
		for (const [scope, sessionId] of wanted) {
			let entry = this.syncs.get(scope);
			if (!entry) {
				const sync = new AccountSync({
					scope,
					store: this.options.store,
					bus: this.options.bus,
					tabId: this.options.tabId,
					locks: this.options.locks,
					api: sessionId ? this.options.accountApi(sessionId) : null,
					linkApi: (link) => this.options.linkApi(link),
					deliver: (message) => {
						if (this.workspace.scope === scope) this.workspace.receive(message);
					},
					isOnline: () => this.options.isOnline(),
					lastPass: this.options.lastPass?.(scope),
					onUnauthorized: (error) => this.options.onUnauthorized?.(scope, error)
				});
				entry = {
					sync,
					sessionId,
					unsubscribe: sync.subscribe(() => this.options.onSyncChange?.())
				};
				this.syncs.set(scope, entry);
				sync.start(scope === this.scope ? SHOWN_ACCOUNT_PERIOD_MS : OTHER_ACCOUNT_PERIOD_MS);
			} else {
				entry.sync.setPeriod(
					scope === this.scope ? SHOWN_ACCOUNT_PERIOD_MS : OTHER_ACCOUNT_PERIOD_MS
				);
			}
		}
		this.options.onSyncChange?.();
	}

	sync(scope = this.scope): AccountSync | null {
		return this.syncs.get(scope)?.sync ?? null;
	}

	syncState(scope = this.scope): SyncState | null {
		return this.sync(scope)?.state ?? null;
	}

	/** Asks every account, or one, for a full pass soon. */
	requestSync(scope?: string, delayMs = 0) {
		for (const [key, entry] of this.syncs) {
			if (scope === undefined || key === scope) entry.sync.requestSync(delayMs);
		}
	}

	/** Runs a full pass for an account now. */
	async syncNow(scope = this.scope) {
		const sync = this.sync(scope);
		if (!sync) return null;
		return sync.syncNow();
	}

	/**
	 * Pages of an account holding changes the server does not have: unsent edits, or a delete
	 * not sent yet. `sharedOnly` counts just the pages with a public link. Signing out removes them from the device.
	 */
	async unsyncedPages(scope: string, options: { sharedOnly?: boolean } = {}) {
		if (scope === this.scope) await this.workspace.flush();
		const pending = new Set(await this.options.store.pendingPageIds(scope));
		const metas = await this.options.store.listPages(scope);
		for (const meta of metas) {
			if (meta.deletedAt !== null && meta.remote) pending.add(meta.id);
		}
		// Signed out, private pages stay pending for good: only pages opened through a public URL are sent.
		if (options.sharedOnly) {
			return metas.filter((meta) => meta.link && meta.deletedAt === null && pending.has(meta.id))
				.length;
		}
		return pending.size;
	}

	/** Removes an account's pages from the device, as signing out does. */
	async removeScope(scope: string) {
		const entry = this.syncs.get(scope);
		if (entry) {
			entry.unsubscribe();
			entry.sync.stop();
			this.syncs.delete(scope);
		}
		this.accounts = this.accounts.filter((account) => account.userId !== scope);
		await this.options.store.deleteScope(scope);
		this.options.bus.post({ type: 'scope', scope, from: this.options.tabId });
		if (scope === this.scope) await this.workspace.refresh();
	}

	/** Signed-out pages worth offering to add to an account: owned, not empty. */
	async anonymousPagesToImport() {
		const pages = await this.options.store.loadScope(ANONYMOUS_SCOPE);
		return pages
			.filter(({ meta, updates }) => {
				if (meta.link || meta.deletedAt !== null || updates.length === 0) return false;
				const doc = new Y.Doc();
				Y.applyUpdate(doc, Y.mergeUpdates(updates.map((entry) => entry.update)));
				const text = readPageText(doc);
				doc.destroy();
				return text.content.trim() !== '';
			})
			.map(({ meta }) => meta.id);
	}

	/** Moves signed-out pages into an account, to be sent from there. */
	async importAnonymous(scope: string, ids: string[]) {
		await this.options.store.movePages(ANONYMOUS_SCOPE, scope, ids);
		for (const changed of [ANONYMOUS_SCOPE, scope]) {
			this.options.bus.post({ type: 'scope', scope: changed, from: this.options.tabId });
		}
		await this.workspace.refresh();
		this.syncs.get(scope)?.sync.requestSync(0);
	}

	/** Keeps a page opened through a public URL and loads it from the server. */
	async addLinkPage(meta: Omit<PageMeta, 'scope' | 'deletedAt' | 'remote' | 'serverSeq'>) {
		while (true) {
			const workspace = this.workspace;
			const scope = workspace.scope;
			try {
				const existing = await this.options.store.getMeta(scope, meta.id);
				if (!existing || existing.link) {
					await this.options.store.putMeta({
						...meta,
						scope,
						deletedAt: null,
						remote: true,
						serverSeq: existing?.serverSeq ?? '0'
					});
					this.options.bus.post({ type: 'page', scope, pageId: meta.id, from: this.options.tabId });
					workspace.receive({
						type: 'page',
						scope,
						pageId: meta.id,
						from: `${this.options.tabId}:link`
					});
					await this.sync(scope)?.pullPage(meta.id);
				}
				const result = await this.options.store.getMeta(scope, meta.id);
				if (workspace === this.workspace) return result;
			} catch (error) {
				if (workspace === this.workspace) throw error;
			}
		}
	}

	destroy() {
		for (const entry of this.syncs.values()) {
			entry.unsubscribe();
			entry.sync.stop();
		}
		this.syncs.clear();
		this.workspace.destroy();
	}
}
