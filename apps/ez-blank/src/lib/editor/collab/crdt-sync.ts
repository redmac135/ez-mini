import type { EditorPage } from '../core/session';
import type { PageCrdtState } from '../persistence/records';
import {
	anchorSelection,
	applyLocalPageText,
	applyRemoteUpdate,
	createPageDoc,
	encodeDocState,
	encodePendingUpdate,
	hasPendingChanges,
	markServerState,
	readPageText,
	snapshotPageDoc,
	type ServerMark
} from './page-doc';

/** The server answered for another account than the one this pass syncs. */
export class AccountChangedError extends Error {
	constructor() {
		super('The signed-in account changed. Your local drafts were preserved.');
		this.name = 'AccountChangedError';
	}
}

export interface RemotePageDoc {
	page_id: string;
	owner_id?: string;
	role: 'owner' | 'edit' | 'view';
	enabled: boolean;
	revision: number;
	head_seq: string;
	compacted_seq: string;
	snapshot: string | null;
	updates: Array<{ seq: string; update: string }>;
}

export interface PageDocsApi {
	getPageDoc(pageId: string, sinceSeq: string, signal?: AbortSignal): Promise<RemotePageDoc>;
	seedPageDoc(
		pageId: string,
		expectedRevision: number,
		signal?: AbortSignal
	): Promise<{ conflict: boolean; enabled: boolean; revision: number }>;
	pushPageDocUpdate(
		pageId: string,
		body: { update: string; client_id: number },
		signal?: AbortSignal
	): Promise<{ seq: string; revision: number }>;
	/** Changes the tombstone or timestamps of a page whose text is a document. */
	writePageMetadata(
		page: {
			id: string;
			created_at: string;
			updated_at: string;
			deleted_at: string | null;
			expected_revision: number | null;
		},
		signal?: AbortSignal
	): Promise<{
		conflict: boolean;
		page: {
			id: string;
			user_id: string;
			title: string;
			content: string;
			created_at: string;
			updated_at: string;
			deleted_at: string | null;
			revision: number;
		} | null;
	}>;
}

/** What a sync pass learned about one CRDT page, for rebasing edits made meanwhile. */
export interface CrdtMerge {
	pageId: string;
	/** The document whose text equals the page the pass started from, or null if the
	 * local draft could not be placed on the server's document. */
	base: Uint8Array | null;
	merged: PageCrdtState;
	revision: number | null;
	canEdit: boolean;
}

export interface CrdtSyncOutcome {
	page: EditorPage;
	merge: CrdtMerge;
	pushed: boolean;
	pulled: boolean;
	/** The local draft had no shared base with the server document; fork it. */
	diverged: boolean;
}

export interface RemoteCrdtHint {
	crdt_seq?: number | string | null;
	revision: number;
	updated_at: string;
}

/**
 * Records a page's local edits as changes in its own document. Callers persist the
 * result before pushing, so a retry after a crash re-sends the same changes instead of
 * creating new ones for text the server already has.
 */
export function captureCrdtEdits(page: EditorPage): EditorPage {
	if (!page.crdt || page.syncStatus === 'synced' || page.sharedRole === 'view') return page;
	if (page.deletedAt !== null) return page;
	const doc = createPageDoc(page.crdt);
	const before = readPageText(doc);
	if (before.content === page.content && before.title === page.title) {
		doc.destroy();
		return page;
	}
	applyLocalPageText(doc, page);
	const crdt = snapshotPageDoc(doc, page.crdt, page.crdt.serverSeq, page.crdt.lineage);
	doc.destroy();
	return { ...page, crdt };
}

/**
 * Merges one page with its server document: local edits since the last merge become
 * Yjs changes, are pushed, and every server update after our cursor is pulled back.
 * Returns null when the server has no document for the page.
 */
export async function syncCrdtPage(
	api: PageDocsApi,
	local: EditorPage,
	remote: RemoteCrdtHint | null,
	options: {
		canEdit: boolean;
		ownerId: string | null;
		signal?: AbortSignal;
		/** Pull the server's updates even when nothing says there are new ones. */
		pull?: boolean;
	}
): Promise<CrdtSyncOutcome | null> {
	const { canEdit, signal } = options;
	// Without edit access, local changes that never reached the server must not stay
	// visible as if they were part of the document: start again from the server.
	const crdt =
		local.crdt && (canEdit || !hasPendingChanges(createPageDoc(local.crdt), local.crdt))
			? local.crdt
			: undefined;
	let doc = createPageDoc(crdt);
	let server: ServerMark = crdt ?? { serverVector: new Uint8Array([0]) };
	let serverSeq = crdt?.serverSeq ?? '0';
	let revision = local.serverRevision ?? remote?.revision ?? null;
	let pulled = false;
	let localBase = true;

	if (!crdt) {
		const fetched = await fetchDoc(api, local.id, '0', options.ownerId, signal);
		if (!fetched.enabled) return null;
		doc = createPageDoc();
		applyFetchedDoc(doc, fetched);
		server = markServerState(doc);
		serverSeq = fetched.head_seq;
		revision = fetched.revision;
		pulled = true;
		const serverText = readPageText(doc);
		// The draft can be replayed onto the document only when the server text has not
		// moved since this device last saw it: every append bumps the revision.
		localBase =
			(serverText.content === local.content && serverText.title === local.title) ||
			(canEdit && local.serverRevision === fetched.revision);
	}

	const diverged = !localBase && local.syncStatus !== 'synced';
	if (localBase && canEdit) applyLocalPageText(doc, local);
	const base = localBase ? encodeDocState(doc) : null;
	const selection = anchorSelection(doc, local);

	let pushed = false;
	const pending = canEdit ? encodePendingUpdate(doc, server) : null;
	if (pending) {
		const result = await api.pushPageDocUpdate(
			local.id,
			{ update: encodeBase64(pending), client_id: doc.clientID },
			signal
		);
		if (!result || !isSeq(result.seq) || !Number.isSafeInteger(result.revision)) {
			throw new Error('Invalid page document response. Your local drafts were preserved.');
		}
		revision = result.revision;
		pushed = true;
	}

	const remoteSeq = remote?.crdt_seq == null ? null : String(remote.crdt_seq);
	if (
		pushed ||
		(options.pull && !pulled) ||
		(remoteSeq && isSeq(remoteSeq) && BigInt(remoteSeq) > BigInt(serverSeq))
	) {
		const fetched = await fetchDoc(api, local.id, serverSeq, options.ownerId, signal);
		if (!fetched.enabled) throw new Error('Invalid page document response.');
		applyFetchedDoc(doc, fetched);
		serverSeq = fetched.head_seq;
		revision = fetched.revision;
		pulled = true;
	}
	if (pushed || pulled) {
		// Everything local was pushed before this read, so the server now has all of it.
		server = markServerState(doc);
	}

	const text = readPageText(doc);
	const merged = snapshotPageDoc(doc, server, serverSeq, crdt?.lineage);
	const contentChanged = text.content !== local.content || text.title !== local.title;
	const page: EditorPage = {
		...local,
		title: text.title,
		content: text.content,
		text: text.content,
		...selection(),
		crdt: merged,
		serverRevision: revision,
		lastSyncedAt: pushed || pulled ? new Date().toISOString() : local.lastSyncedAt,
		updatedAt:
			remote && contentChanged && Date.parse(remote.updated_at) > Date.parse(local.updatedAt)
				? remote.updated_at
				: local.updatedAt,
		syncStatus: local.deletedAt === null && !hasPendingChanges(doc, server) ? 'synced' : 'dirty',
		isEphemeral: false
	};
	doc.destroy();
	return {
		page,
		merge: { pageId: local.id, base, merged, revision, canEdit },
		pushed,
		pulled,
		diverged
	};
}

/**
 * Re-applies a page's edits made while a sync pass ran on top of what the pass merged.
 * `current` is the live page, `source` the page the pass started from, and `next` the
 * page the caller would otherwise keep.
 */
export function rebaseCrdtPage(
	current: EditorPage,
	source: EditorPage | null,
	next: EditorPage,
	merge: CrdtMerge
): { page: EditorPage; fork: boolean } {
	// A page replaced from another tab during the pass carries its own document; its
	// text is based on that, not on what this pass started from.
	const replaced = !!current.crdt && current.crdt !== source?.crdt;
	const baseState = replaced ? current.crdt!.state : merge.base;
	const doc = createPageDoc();
	if (baseState) applyRemoteUpdate(doc, baseState);
	const canApplyText = merge.canEdit && !!baseState;
	if (canApplyText) applyLocalPageText(doc, current);
	const selection = anchorSelection(doc, current);
	applyRemoteUpdate(doc, merge.merged.state);
	const text = readPageText(doc);
	const pending = hasPendingChanges(doc, merge.merged);
	const changedDuringPass =
		!!source && (current.content !== source.content || current.title !== source.title);
	const page: EditorPage = {
		...next,
		title: text.title,
		content: text.content,
		text: text.content,
		...selection(),
		crdt: snapshotPageDoc(doc, merge.merged, merge.merged.serverSeq, merge.merged.lineage),
		serverRevision: merge.revision ?? next.serverRevision,
		syncStatus: pending || next.syncStatus !== 'synced' ? 'dirty' : 'synced'
	};
	doc.destroy();
	return { page, fork: !canApplyText && merge.canEdit && changedDuringPass };
}

async function fetchDoc(
	api: PageDocsApi,
	pageId: string,
	sinceSeq: string,
	ownerId: string | null,
	signal?: AbortSignal
) {
	const doc = await api.getPageDoc(pageId, sinceSeq, signal);
	if (doc && ownerId !== null && typeof doc.owner_id === 'string' && doc.owner_id !== ownerId)
		throw new AccountChangedError();
	if (
		!doc ||
		doc.page_id !== pageId ||
		(ownerId !== null && doc.owner_id !== ownerId) ||
		typeof doc.enabled !== 'boolean' ||
		!Number.isSafeInteger(doc.revision) ||
		!isSeq(doc.head_seq) ||
		BigInt(doc.head_seq) < BigInt(sinceSeq) ||
		(doc.snapshot !== null && typeof doc.snapshot !== 'string') ||
		!Array.isArray(doc.updates) ||
		doc.updates.some((entry) => !entry || !isSeq(entry.seq) || typeof entry.update !== 'string')
	) {
		throw new Error('Invalid page document response. Your local drafts were preserved.');
	}
	return doc;
}

/** Applies a fetched document. A bad snapshot fails; a bad logged update is skipped. */
function applyFetchedDoc(doc: ReturnType<typeof createPageDoc>, fetched: RemotePageDoc) {
	try {
		if (fetched.snapshot) applyRemoteUpdate(doc, decodeBase64(fetched.snapshot));
	} catch {
		throw new Error('Invalid page document response. Your local drafts were preserved.');
	}
	for (const entry of fetched.updates) {
		try {
			applyRemoteUpdate(doc, decodeBase64(entry.update));
		} catch {
			// Skipped: one invalid logged update must not make the whole page unreadable.
		}
	}
}

function isSeq(value: unknown): value is string {
	return typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value);
}

function encodeBase64(value: Uint8Array) {
	let binary = '';
	for (let offset = 0; offset < value.length; offset += 0x8000) {
		binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

function decodeBase64(value: string) {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
