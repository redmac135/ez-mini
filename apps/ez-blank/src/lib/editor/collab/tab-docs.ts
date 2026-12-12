import * as Y from 'yjs';
import type { EditorPage } from '../core/session';
import type { PageCrdtState } from '../persistence/records';
import { mergeStoredPage } from '../persistence/storage';
import {
	anchorSelection,
	applyLocalPageText,
	bootstrapPageCrdt,
	lineageCompatible,
	newPageDoc,
	readPageText,
	snapshotPageDoc
} from './page-doc';
import {
	encodeLiveCursor,
	encodeLiveCursorFromDoc,
	resolveLiveCursors,
	resolveLiveCursorsInDoc,
	type LiveCursor,
	type RemoteCursorSource,
	type ResolvedRemoteCursor
} from './live-page';

/**
 * One Yjs document per open page, owned by this tab for as long as the tab lives. Every edit
 * the person types is recorded in it at once, under this tab's own client ID, so the tab is
 * a collaborator like any other: its changes merge with the other tabs' and the server's
 * instead of replacing them.
 *
 * The document only ever grows by merging. Nothing replaces it with a stored copy, which is
 * what keeps a late or stale read from taking back text the person already typed, and what
 * keeps one client ID from ever writing two different changes at the same position.
 */
export interface TabDocs {
	/** This tab already holds a live document for the page. */
	has(pageId: string): boolean;
	/** The page with a document: one built from its text when it has none. */
	ensure(page: EditorPage): EditorPage;
	/**
	 * Records the page's text in its document as this tab's edit and returns the page with the
	 * document's state. The page's text must be the document's text plus the person's edit.
	 */
	capture(page: EditorPage): EditorPage;
	/**
	 * Brings the stored copy of a page into this tab by merging it with the tab's document, so
	 * text typed here and not yet saved survives. The caret stays on the text it was in. A
	 * stored copy on another base replaces the tab's document, as a save across bases keeps the
	 * stored one; the caller keeps any of the tab's text that is not stored yet.
	 */
	absorb(stored: EditorPage, current: EditorPage): EditorPage;
	/** Merges document state a sync pass produced into the tab's document. */
	merge(page: EditorPage): EditorPage;
	/** This tab's selection as positions in the page document, or null while it is unsaved. */
	cursor(page: EditorPage): LiveCursor | null;
	/** Where other collaborators' selections are in this tab's text. */
	resolve(page: EditorPage, peers: readonly RemoteCursorSource[]): ResolvedRemoteCursor[];
	/** Drops the documents of pages this tab no longer shows. */
	retain(pageIds: ReadonlySet<string>): void;
	/** Drops one page's document, for a page whose base was replaced. */
	reset(pageId: string): void;
	destroy(): void;
}

interface Entry {
	doc: Y.Doc;
	lineage: string | undefined;
	/** The last state this tab handed out, so a changed page state is noticed by identity. */
	produced: PageCrdtState | null;
	/** The document gained changes that no handed-out state holds. */
	changed: boolean;
}

export function createTabDocs(options: { writerId: string }): TabDocs {
	const entries = new Map<string, Entry>();

	function open(pageId: string, crdt: PageCrdtState): Entry {
		let entry = entries.get(pageId);
		if (
			entry &&
			!lineageCompatible({ lineage: entry.lineage, state: Y.encodeStateAsUpdate(entry.doc) }, crdt)
		) {
			entry.doc.destroy();
			entries.delete(pageId);
			entry = undefined;
		}
		// An older version of the app drops a base's name but keeps its changes; keep the name.
		if (entry) entry.lineage ??= crdt.lineage;
		if (!entry) {
			const created: Entry = {
				doc: newPageDoc(),
				lineage: crdt.lineage,
				produced: null,
				changed: true
			};
			created.doc.on('update', () => {
				created.changed = true;
			});
			entries.set(pageId, created);
			entry = created;
		}
		if (entry.produced !== crdt) {
			// A state this tab did not produce. Keep what the tab holds and add what it carries.
			Y.applyUpdate(entry.doc, crdt.state);
		}
		return entry;
	}

	function snapshot(entry: Entry, marks: PageCrdtState): PageCrdtState {
		const crdt = snapshotPageDoc(entry.doc, marks, marks.serverSeq, entry.lineage);
		entry.produced = crdt;
		entry.changed = false;
		return crdt;
	}

	return {
		has(pageId) {
			return entries.has(pageId);
		},

		ensure(page) {
			// Shared and link pages get their document from the server, never from this tab's text.
			if (page.crdt || page.deletedAt !== null || page.sharedRole || page.link) return page;
			return { ...page, crdt: bootstrapPageCrdt(page) };
		},

		capture(page) {
			if (!page.crdt || page.sharedRole === 'view' || page.deletedAt !== null) return page;
			const entry = open(page.id, page.crdt);
			const text = readPageText(entry.doc);
			if (text.content !== page.content || text.title !== page.title) {
				applyLocalPageText(entry.doc, page);
			}
			if (!entry.changed && entry.produced === page.crdt) return page;
			return { ...page, crdt: snapshot(entry, page.crdt) };
		},

		absorb(stored, current) {
			if (!current.crdt || !stored.crdt) return mergeStoredPage(stored, current, options.writerId);
			if (!lineageCompatible(current.crdt, stored.crdt)) {
				entries.get(current.id)?.doc.destroy();
				entries.delete(current.id);
				return {
					...stored,
					selectionStart: Math.min(current.selectionStart, stored.content.length),
					selectionEnd: Math.min(current.selectionEnd, stored.content.length)
				};
			}
			const entry = open(current.id, current.crdt);
			const selection = anchorSelection(entry.doc, current);
			const merged = mergeStoredPage(stored, current, options.writerId);
			if (!merged.crdt) return merged;
			Y.applyUpdate(entry.doc, merged.crdt.state);
			const text = readPageText(entry.doc);
			return {
				...merged,
				title: text.title,
				content: text.content,
				text: text.content,
				...selection(),
				crdt: snapshot(entry, merged.crdt)
			};
		},

		merge(page) {
			if (!page.crdt) return page;
			const entry = open(page.id, page.crdt);
			const text = readPageText(entry.doc);
			if (text.content === page.content && text.title === page.title && !entry.changed) {
				entry.produced = page.crdt;
				return page;
			}
			const selection = anchorSelection(entry.doc, page);
			return {
				...page,
				title: text.title,
				content: text.content,
				text: text.content,
				...selection(),
				crdt: snapshot(entry, page.crdt)
			};
		},

		cursor(page) {
			const entry = entries.get(page.id);
			if (!entry) return encodeLiveCursor(page);
			return encodeLiveCursorFromDoc(entry.doc, page);
		},

		resolve(page, peers) {
			const entry = entries.get(page.id);
			if (!entry) return resolveLiveCursors(page, peers);
			if (readPageText(entry.doc).content !== page.content) return resolveLiveCursors(page, peers);
			return resolveLiveCursorsInDoc(entry.doc, peers);
		},

		retain(pageIds) {
			for (const [pageId, entry] of entries) {
				if (pageIds.has(pageId)) continue;
				entry.doc.destroy();
				entries.delete(pageId);
			}
		},

		reset(pageId) {
			entries.get(pageId)?.doc.destroy();
			entries.delete(pageId);
		},

		destroy() {
			for (const entry of entries.values()) entry.doc.destroy();
			entries.clear();
		}
	};
}
