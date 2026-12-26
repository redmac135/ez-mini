import * as Y from 'yjs';
import {
	anchorSelection,
	applyTextSpan,
	encodeCursor,
	newPageDoc,
	readPageText,
	resolveCursors,
	setPageContent,
	setPageTitle,
	type CursorPeer,
	type EncodedCursor,
	type ResolvedCursor,
	type TextSelection
} from './doc';
import {
	FOLDERS_KEY,
	emptyFolders,
	folderLock,
	readFolderState,
	type FolderState
} from './folders';
import {
	laterTime,
	type LocalStore,
	type PageAccess,
	type PageLink,
	type PageMeta,
	type StoredPage
} from './local-store';
import type { Locks } from './locks';
import type { TabBus, TabMessage } from './tab-bus';

/**
 * One account's pages as this tab holds them: a Yjs document per page, built from the device
 * log in IndexedDB and kept current from three directions.
 *
 * - The person's edits are applied to the document at once and appended to the log as this
 *   tab's own update, then announced to the other tabs.
 * - Other tabs' updates arrive on the tab bus and are merged in.
 * - The server's updates arrive from sync and from the page's live room.
 *
 * Because every change is a CRDT update and documents only ever merge, it does not matter in
 * which order these arrive or how often: every tab ends up with the same text. Nothing ever
 * replaces a document with a stored copy, so a late read can never take back typed text.
 */

export interface PageView {
	id: string;
	title: string;
	content: string;
	access: PageAccess;
	link?: PageLink;
	createdAt: string;
	updatedAt: string;
	/** The server has the page. */
	remote: boolean;
	/** This device holds edits the server does not have yet. */
	pending: boolean;
	/** Shown but not stored: a new page nobody has typed in yet. */
	draft: boolean;
	/**
	 * Listed by the server, its text still on the way. The title is the server's; the page is
	 * shown read-only until the text arrives, which sync fetches first once the page is open.
	 */
	loading: boolean;
	selectionStart: number;
	selectionEnd: number;
}

export interface WorkspaceOptions {
	scope: string;
	store: LocalStore;
	bus: TabBus;
	tabId: string;
	/** A page this tab showed is gone: deleted, revoked, or its account removed. */
	onGone?(pageId: string): void;
	/** This tab stored a local edit for a page, which sync should send. */
	onStored?(pageId: string): void;
	/** The person edited a page here: the update, at once, before it is stored or sent. */
	onLocalUpdate?(pageId: string, update: Uint8Array): void;
	/** The person changed folders here, which sync should send. */
	onFoldersChanged?(): void;
	/** Orders this tab's folder changes with other tabs' and with sync's. */
	locks?: Locks;
	now?: () => string;
}

/** Edits the person makes in this tab. */
export const LOCAL_ORIGIN = Symbol('local');
/** Changes from storage, other tabs, and the server. */
const EXTERNAL_ORIGIN = Symbol('external');

interface Entry {
	meta: PageMeta;
	doc: Y.Doc;
	draft: boolean;
	pending: boolean;
	selection: TextSelection;
	view: PageView | null;
	/** Local updates not stored yet. */
	queue: Uint8Array[];
	/**
	 * The page text as of the last local edit, so showing the page after typing does not read
	 * the whole document back out of Yjs. Cleared by any change from elsewhere.
	 */
	content: string | null;
	saving: Promise<void>;
	saveScheduled: boolean;
}

const COMPACT_THRESHOLD = 64;

export class Workspace {
	readonly scope: string;
	hydrated = false;
	/** The last save to this device failed; edits are held in memory and retried. */
	saveFailed = false;
	/** Reading this device's storage failed. */
	loadFailed = false;
	/** The account's folders and where its pages are filed (issue #52). */
	folders: FolderState = emptyFolders();

	private readonly options: WorkspaceOptions;
	private readonly entries = new Map<string, Entry>();
	private readonly listeners = new Set<() => void>();
	private emitScheduled = false;
	private destroyed = false;
	private readonly unsubscribe: () => void;
	private loading: Promise<void> | null = null;
	/** The last stored update this tab has read. The log only grows, so what it lacks comes after. */
	private lastKey: number | undefined;

	constructor(options: WorkspaceOptions) {
		this.options = options;
		this.scope = options.scope;
		this.unsubscribe = options.bus.subscribe((message) => this.receive(message));
	}

	private now() {
		return this.options.now?.() ?? new Date().toISOString();
	}

	subscribe(listener: () => void) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private emit() {
		if (this.emitScheduled || this.destroyed) return;
		this.emitScheduled = true;
		queueMicrotask(() => {
			this.emitScheduled = false;
			if (this.destroyed) return;
			for (const listener of this.listeners) listener();
		});
	}

	/** Reads the scope from the device. Safe to call again: it only adds what is missing. */
	hydrate(): Promise<void> {
		this.loading ??= this.load().finally(() => {
			this.loading = null;
		});
		return this.loading;
	}

	/** Reads the device again, for a tab that may have missed messages while hidden. */
	refresh() {
		return this.hydrate();
	}

	private async load() {
		let stored: StoredPage[];
		try {
			stored = await this.options.store.loadScope(this.scope, this.lastKey);
		} catch (error) {
			console.error('Could not read pages from this device.', error);
			this.loadFailed = !this.hydrated;
			this.emit();
			return;
		}
		if (this.destroyed) return;
		const seen = new Set<string>();
		const again = this.lastKey !== undefined;
		for (const page of stored) {
			seen.add(page.meta.id);
			// A page this tab does not hold needs all of its log, not only the new part.
			if (again && page.meta.deletedAt === null && !this.entries.has(page.meta.id))
				await this.reloadPage(page.meta.id);
			else this.absorb(page);
			for (const { key } of page.updates) this.lastKey = Math.max(this.lastKey ?? 0, key);
			if (page.updates.length > COMPACT_THRESHOLD) {
				void this.options.store.compact(this.scope, page.meta.id).catch(() => {});
			}
		}
		for (const [id, entry] of this.entries) {
			if (!seen.has(id) && !entry.draft) this.drop(id);
		}
		await this.loadFolders();
		this.hydrated = true;
		this.loadFailed = false;
		this.emit();
	}

	/** Brings a stored page into this tab, merging with what the tab already holds. */
	private absorb(page: StoredPage) {
		const entry = this.entries.get(page.meta.id);
		if (page.meta.deletedAt !== null) {
			if (entry) this.drop(page.meta.id);
			return;
		}
		const target = entry ?? this.createEntry(page.meta, false);
		this.applyStatus(target, page);
		if (page.updates.length > 0) {
			this.applyExternal(
				target,
				page.updates.length === 1
					? page.updates[0]!.update
					: Y.mergeUpdates(page.updates.map((update) => update.update))
			);
		}
	}

	/** Takes a page's stored record. A page that did not change keeps its view, so nothing redraws. */
	private applyStatus(entry: Entry, { meta, pending }: Omit<StoredPage, 'updates'>) {
		if (
			entry.view &&
			!entry.draft &&
			entry.pending === pending &&
			JSON.stringify(entry.meta) === JSON.stringify(meta)
		)
			return;
		entry.meta = meta;
		entry.draft = false;
		entry.pending = pending;
		entry.view = null;
		this.emit();
	}

	private createEntry(meta: PageMeta, draft: boolean): Entry {
		const doc = newPageDoc(meta.id);
		const entry: Entry = {
			meta,
			doc,
			draft,
			pending: false,
			selection: { selectionStart: 0, selectionEnd: 0 },
			view: null,
			queue: [],
			content: null,
			saving: Promise.resolve(),
			saveScheduled: false
		};
		doc.on('update', (update: Uint8Array, origin: unknown) => {
			entry.view = null;
			if (origin !== LOCAL_ORIGIN) entry.content = null;
			if (origin === LOCAL_ORIGIN) {
				entry.queue.push(update);
				this.scheduleSave(entry);
				if (!entry.draft) this.options.onLocalUpdate?.(entry.meta.id, update);
			}
			this.emit();
		});
		this.entries.set(meta.id, entry);
		return entry;
	}

	private applyExternal(entry: Entry, update: Uint8Array) {
		const selection = anchorSelection(entry.doc, entry.selection);
		try {
			Y.applyUpdate(entry.doc, update, EXTERNAL_ORIGIN);
		} catch (error) {
			console.error(`Could not apply an update to page ${entry.meta.id}.`, error);
			return;
		}
		entry.selection = selection();
	}

	private drop(id: string) {
		const entry = this.entries.get(id);
		if (!entry) return;
		this.entries.delete(id);
		entry.doc.destroy();
		this.emit();
		this.options.onGone?.(id);
	}

	// ---------------------------------------------------------------------------------------
	// Reading

	/** Visible pages, most recently changed first. */
	pages(): PageView[] {
		return [...this.entries.values()]
			.map((entry) => this.viewOf(entry))
			.sort((left, right) =>
				left.updatedAt === right.updatedAt
					? left.id.localeCompare(right.id)
					: left.updatedAt < right.updatedAt
						? 1
						: -1
			);
	}

	page(id: string): PageView | null {
		const entry = this.entries.get(id);
		return entry ? this.viewOf(entry) : null;
	}

	has(id: string) {
		return this.entries.has(id);
	}

	/** Pages with edits this device has not sent. Drafts hold nothing worth keeping yet. */
	pendingCount() {
		let count = 0;
		for (const entry of this.entries.values()) {
			if (!entry.draft && (entry.pending || entry.queue.length > 0)) count += 1;
		}
		return count;
	}

	private viewOf(entry: Entry): PageView {
		if (entry.view) return entry.view;
		const text = readPageText(entry.doc, entry.content);
		const loading = !!entry.meta.awaitingText && text.content === '' && !entry.draft;
		entry.view = {
			id: entry.meta.id,
			title: loading && entry.meta.title ? entry.meta.title : text.title,
			content: text.content,
			access: entry.meta.access,
			...(entry.meta.link ? { link: entry.meta.link } : {}),
			createdAt: entry.meta.createdAt,
			updatedAt: entry.meta.updatedAt,
			remote: entry.meta.remote,
			pending: entry.pending || entry.queue.length > 0,
			draft: entry.draft,
			loading,
			selectionStart: Math.min(entry.selection.selectionStart, text.content.length),
			selectionEnd: Math.min(entry.selection.selectionEnd, text.content.length)
		};
		return entry.view;
	}

	// ---------------------------------------------------------------------------------------
	// Editing

	/** A new, empty owned page. It is stored when the person first types in it. */
	createDraft(id: string = crypto.randomUUID()): string {
		const existing = this.entries.get(id);
		if (existing) return id;
		const now = this.now();
		this.createEntry(
			{
				scope: this.scope,
				id,
				access: 'owner',
				createdAt: now,
				updatedAt: now,
				deletedAt: null,
				remote: false,
				serverSeq: '0'
			},
			true
		);
		this.emit();
		return id;
	}

	/** Forgets untouched drafts other than `keepId`. */
	discardEmptyDrafts(keepId: string | null) {
		for (const [id, entry] of this.entries) {
			if (id !== keepId && entry.draft && entry.queue.length === 0) {
				this.entries.delete(id);
				entry.doc.destroy();
				this.emit();
			}
		}
	}

	/**
	 * Records the editor's new text and caret as this tab's edit. With `edit`, the span the
	 * editor replaced in the page's current text, only that span goes into the document; without
	 * it, the two texts are compared to find it.
	 */
	edit(
		id: string,
		state: { text: string; selectionStart: number; selectionEnd: number },
		edit: { from: number; to: number; insert: string } | null = null
	) {
		const entry = this.entries.get(id);
		if (!entry || !this.canEdit(entry)) return false;
		entry.selection = {
			selectionStart: state.selectionStart,
			selectionEnd: state.selectionEnd
		};
		const text = entry.doc.getText('content');
		if (edit && entry.content !== null && validSpan(edit, text.length, state.text.length)) {
			entry.meta = { ...entry.meta, updatedAt: this.now() };
			applyTextSpan(entry.doc, edit, LOCAL_ORIGIN);
		} else {
			const before = entry.content ?? text.toString();
			if (before !== state.text) {
				entry.meta = { ...entry.meta, updatedAt: this.now() };
				setPageContent(entry.doc, state.text, LOCAL_ORIGIN);
			}
		}
		entry.content = state.text;
		entry.view = null;
		this.emit();
		return true;
	}

	select(id: string, selection: TextSelection) {
		const entry = this.entries.get(id);
		if (!entry) return;
		entry.selection = { ...selection };
		entry.view = null;
		this.emit();
	}

	setTitle(id: string, title: string) {
		const entry = this.entries.get(id);
		if (!entry || !this.canEdit(entry)) return false;
		entry.meta = { ...entry.meta, updatedAt: this.now() };
		setPageTitle(entry.doc, title, LOCAL_ORIGIN);
		return true;
	}

	private canEdit(entry: Entry) {
		return entry.meta.access !== 'view' && entry.meta.deletedAt === null;
	}

	/**
	 * Deletes an owned page, or removes a public-link page from this device. A deleted owned
	 * page stays as a hidden record until sync sends the delete.
	 */
	async delete(id: string) {
		const entry = this.entries.get(id);
		if (!entry) return;
		const { meta } = entry;
		if (!meta.link && meta.access !== 'owner') return;
		this.entries.delete(id);
		entry.doc.destroy();
		this.emit();
		await entry.saving;
		if (entry.draft) return;
		if (meta.link) await this.options.store.removePage(this.scope, id);
		else await this.options.store.updateMeta(this.scope, id, { deletedAt: this.now() });
		this.post({ type: 'page', scope: this.scope, pageId: id, from: this.options.tabId });
		this.options.onStored?.(id);
	}

	/**
	 * Applies an update the live room relayed: a stored one, which sync stores, or a
	 * collaborator's draft, whose stored copy follows. Merging the same update twice is harmless.
	 */
	applyRemote(id: string, update: Uint8Array) {
		const entry = this.entries.get(id);
		if (entry) this.applyExternal(entry, update);
	}

	/** A selection as positions collaborators can resolve. */
	cursorFor(id: string): EncodedCursor | null {
		const entry = this.entries.get(id);
		return entry ? encodeCursor(entry.doc, entry.selection) : null;
	}

	resolveCursors(id: string, peers: readonly CursorPeer[]): ResolvedCursor[] {
		const entry = this.entries.get(id);
		return entry ? resolveCursors(entry.doc, peers) : [];
	}

	/** The page's document, for code that needs Yjs state such as a first push. */
	stateOf(id: string): Uint8Array | null {
		const entry = this.entries.get(id);
		return entry ? Y.encodeStateAsUpdate(entry.doc) : null;
	}

	// ---------------------------------------------------------------------------------------
	// Saving

	private scheduleSave(entry: Entry) {
		if (entry.saveScheduled) return;
		entry.saveScheduled = true;
		queueMicrotask(() => {
			entry.saveScheduled = false;
			entry.saving = entry.saving.then(() => this.save(entry));
		});
	}

	private async save(entry: Entry) {
		if (entry.queue.length === 0 || this.entries.get(entry.meta.id) !== entry) return;
		// They stay in the queue until they are stored: a page being saved is not an empty one.
		const count = entry.queue.length;
		const update = count === 1 ? entry.queue[0]! : Y.mergeUpdates(entry.queue);
		let stored: boolean;
		try {
			stored = await this.options.store.addLocalUpdate(
				this.scope,
				entry.meta.id,
				update,
				entry.draft ? entry.meta : undefined
			);
		} catch (error) {
			console.error('Could not save to this device.', error);
			this.saveFailed = true;
			this.emit();
			return;
		}
		if (!stored) {
			// Deleted or revoked meanwhile, possibly by another tab: the page goes away here too.
			if (this.entries.get(entry.meta.id) === entry) this.drop(entry.meta.id);
			return;
		}
		entry.queue.splice(0, count);
		entry.draft = false;
		entry.pending = true;
		entry.view = null;
		if (this.saveFailed) this.saveFailed = false;
		this.emit();
		this.post({
			type: 'update',
			scope: this.scope,
			pageId: entry.meta.id,
			update,
			from: this.options.tabId
		});
		this.options.onStored?.(entry.meta.id);
	}

	/** Stores a draft as it is, so a page nobody typed in yet can still be shared. */
	async materialize(id: string) {
		const entry = this.entries.get(id);
		if (!entry) return false;
		if (entry.draft && entry.queue.length === 0) {
			entry.queue.push(Y.encodeStateAsUpdate(entry.doc));
			this.scheduleSave(entry);
		}
		await this.flush();
		return !this.entries.get(id)?.draft;
	}

	/** Retries saving held edits, after a failed save. */
	retrySaves() {
		for (const entry of this.entries.values()) {
			if (entry.queue.length > 0) entry.saving = entry.saving.then(() => this.save(entry));
		}
		return this.flush();
	}

	/** Resolves once every edit made so far is stored. */
	async flush() {
		await Promise.resolve();
		await Promise.all([...this.entries.values()].map((entry) => entry.saving));
	}

	// ---------------------------------------------------------------------------------------
	// Other tabs and sync

	private post(message: TabMessage) {
		this.options.bus.post(message);
	}

	/** Messages from other tabs, and from sync in this tab. */
	receive(message: TabMessage) {
		if (this.destroyed || message.scope !== this.scope || message.from === this.options.tabId) {
			return;
		}
		switch (message.type) {
			case 'update': {
				const entry = this.entries.get(message.pageId);
				if (entry && !entry.draft) {
					// The page's text has arrived; it stops showing as loading.
					if (entry.meta.awaitingText) entry.meta = { ...entry.meta, awaitingText: false };
					this.applyExternal(entry, message.update);
					void this.readStatus(message.pageId);
				} else void this.reloadPage(message.pageId);
				return;
			}
			case 'page':
				void this.reloadPage(message.pageId);
				return;
			case 'sent':
				void this.readStatus(message.pageId);
				return;
			case 'reset':
				void this.reloadPage(message.pageId, true);
				return;
			case 'scope':
				void this.refresh();
				return;
			case 'folders':
				void this.loadFolders().then(() => this.emit());
				return;
		}
	}

	private async loadFolders() {
		try {
			const stored = await this.options.store.getSetting<unknown>(this.scope, FOLDERS_KEY);
			if (!this.destroyed) this.folders = readFolderState(stored);
		} catch {
			// Folders are a view of the pages; without them every page shows unfiled.
		}
	}

	/**
	 * Changes the account's folders: at once in this tab, then on the device under the folder
	 * lock, applied to what is stored so a change another tab or sync made in between is kept.
	 */
	async changeFolders(change: (state: FolderState, now: string) => FolderState) {
		if (this.destroyed) return;
		const now = this.now();
		this.folders = change(this.folders, now);
		this.emit();
		const save = async () => {
			const stored = readFolderState(
				await this.options.store.getSetting<unknown>(this.scope, FOLDERS_KEY)
			);
			const next = change(stored, now);
			await this.options.store.putSetting(this.scope, FOLDERS_KEY, next);
			return next;
		};
		try {
			const next = this.options.locks
				? await this.options.locks.run(folderLock(this.scope), save)
				: await save();
			if (this.destroyed) return;
			this.folders = next;
			this.emit();
			this.options.bus.post({ type: 'folders', scope: this.scope, from: this.options.tabId });
			this.options.onFoldersChanged?.();
		} catch (error) {
			console.error('Could not save folders on this device.', error);
		}
	}

	/**
	 * Reads a page's record again, not its text: after its edits were sent, or for the time of its
	 * last change, which sync moves to the server's so every device orders the page list alike.
	 */
	private async readStatus(id: string) {
		let status: Omit<StoredPage, 'updates'> | null;
		try {
			status = await this.options.store.getStatus(this.scope, id);
		} catch {
			return;
		}
		const entry = this.entries.get(id);
		if (this.destroyed || !status || status.meta.deletedAt !== null || !entry || entry.draft)
			return;
		const updatedAt = laterTime(status.meta.updatedAt, entry.meta.updatedAt);
		this.applyStatus(entry, { ...status, meta: { ...status.meta, updatedAt } });
	}

	private async reloadPage(id: string, rebuild = false) {
		let page: StoredPage | null;
		try {
			page = await this.options.store.loadPage(this.scope, id);
		} catch {
			return;
		}
		if (this.destroyed) return;
		const entry = this.entries.get(id);
		if (!page || page.meta.deletedAt !== null) {
			if (entry && !entry.draft) this.drop(id);
			return;
		}
		if (rebuild && entry) {
			// The page's history here was replaced; start over from what is stored.
			this.entries.delete(id);
			entry.doc.destroy();
		}
		this.absorb(page);
	}

	destroy() {
		this.destroyed = true;
		this.unsubscribe();
		for (const entry of this.entries.values()) entry.doc.destroy();
		this.entries.clear();
		this.listeners.clear();
	}
}

/** A span that fits the page's current length and turns it into the editor's length. */
function validSpan(
	edit: { from: number; to: number; insert: string },
	length: number,
	next: number
) {
	return (
		edit.from >= 0 &&
		edit.from <= edit.to &&
		edit.to <= length &&
		length - (edit.to - edit.from) + edit.insert.length === next
	);
}
