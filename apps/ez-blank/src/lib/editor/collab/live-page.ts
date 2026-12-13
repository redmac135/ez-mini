import * as Y from 'yjs';
import type { EditorPage } from '../core/session';
import {
	anchorSelection,
	applyLocalPageText,
	applyRemoteUpdate,
	createPageDoc,
	hasPendingChanges,
	readPageText,
	snapshotPageDoc,
	type ServerMark
} from './page-doc';

// Must match page-doc.ts and the Worker.
const DOC_CONTENT = 'content';

/** Two encoded Yjs positions in the page text: where a selection starts and ends. */
export interface LiveCursor {
	start: string;
	end: string;
}

export interface RemoteCursorSource {
	id: string;
	name: string;
	color: string;
	cursor: LiveCursor | null;
}

export interface ResolvedRemoteCursor {
	id: string;
	name: string;
	color: string;
	start: number;
	end: number;
}

export interface LiveApplyResult {
	page: EditorPage;
	/** Updates after the page's cursor are waiting for one that is missing; pull them. */
	gap: boolean;
}

/**
 * Applies validated updates the live room relayed, in order from the page's server cursor.
 * Local edits not yet recorded in the document are kept, and the caret follows the text
 * it was in. Updates already applied are skipped; the first missing or out-of-order one
 * stops the run and reports a gap, so the caller pulls through the document route instead.
 */
export function applyLiveUpdates(
	page: EditorPage,
	updates: ReadonlyMap<string, Uint8Array>,
	canEdit: boolean
): LiveApplyResult {
	if (!page.crdt || page.deletedAt !== null) return { page, gap: false };
	let seq = BigInt(page.crdt.serverSeq);
	const hasNewer = () => [...updates.keys()].some((key) => BigInt(key) > seq);
	if (!updates.has(String(seq + 1n))) return { page, gap: hasNewer() };

	const doc = createPageDoc(page.crdt);
	if (canEdit) applyLocalPageText(doc, page);
	const selection = anchorSelection(doc, page);
	let mark: ServerMark = page.crdt;
	let applied = false;
	for (let update = updates.get(String(seq + 1n)); update; update = updates.get(String(seq + 1n))) {
		// An update that builds on changes this device does not know the server has cannot
		// move the server mark safely; the document route returns them in order.
		if (!buildsOnServerState(update, mark)) break;
		try {
			applyRemoteUpdate(doc, update);
		} catch {
			break;
		}
		mark = mergeServerMark(mark, update);
		seq += 1n;
		applied = true;
	}
	if (!applied) {
		doc.destroy();
		return { page, gap: true };
	}

	const text = readPageText(doc);
	const next: EditorPage = {
		...page,
		title: text.title,
		content: text.content,
		text: text.content,
		...selection(),
		crdt: snapshotPageDoc(doc, mark, String(seq), page.crdt.lineage),
		syncStatus: hasPendingChanges(doc, mark) ? 'dirty' : 'synced'
	};
	doc.destroy();
	return { page: next, gap: hasNewer() };
}

/**
 * What the server has after it stored `update` on top of `mark`. Only ever adds what the
 * update holds, so it never claims a local change the server is missing.
 */
export function mergeServerMark(mark: ServerMark, update: Uint8Array): Required<ServerMark> {
	const vector = Y.decodeStateVector(mark.serverVector);
	for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update))) {
		if (clock > (vector.get(client) ?? 0)) vector.set(client, clock);
	}
	const known = mark.serverDeletes ? Y.decodeSnapshot(mark.serverDeletes).ds : Y.createDeleteSet();
	const deletes = Y.mergeDeleteSets([known, Y.decodeUpdate(update).ds]);
	return {
		serverVector: Y.encodeStateVector(vector),
		serverDeletes: Y.encodeSnapshot(Y.createSnapshot(deletes, new Map()))
	};
}

function buildsOnServerState(update: Uint8Array, mark: ServerMark) {
	const vector = Y.decodeStateVector(mark.serverVector);
	try {
		for (const [client, clock] of Y.parseUpdateMeta(update).from) {
			if (clock > (vector.get(client) ?? 0)) return false;
		}
	} catch {
		return false;
	}
	return true;
}

/**
 * The page's selection as document positions, which stay put while others edit. Returns
 * null while the page has edits not yet recorded in its document: those positions would
 * point at text nobody else can resolve yet.
 */
export function encodeLiveCursor(page: EditorPage): LiveCursor | null {
	if (!page.crdt || page.deletedAt !== null) return null;
	const doc = createPageDoc(page.crdt);
	try {
		return encodeLiveCursorFromDoc(doc, page);
	} finally {
		doc.destroy();
	}
}

/** The same, for a document the caller already holds. */
export function encodeLiveCursorFromDoc(
	doc: Y.Doc,
	page: Pick<EditorPage, 'content' | 'selectionStart' | 'selectionEnd'>
): LiveCursor | null {
	const text = doc.getText(DOC_CONTENT);
	if (text.toString() !== page.content) return null;
	const encode = (index: number) =>
		toBase64(
			Y.encodeRelativePosition(
				Y.createRelativePositionFromTypeIndex(text, Math.max(0, Math.min(index, text.length)))
			)
		);
	return { start: encode(page.selectionStart), end: encode(page.selectionEnd) };
}

/**
 * Where collaborators' cursors are in this device's text, including its own unsynced
 * edits. A cursor in text this device has not received yet is left out until it arrives.
 */
export function resolveLiveCursors(
	page: EditorPage,
	peers: readonly RemoteCursorSource[]
): ResolvedRemoteCursor[] {
	const placed = peers.filter((peer) => peer.cursor);
	if (!page.crdt || placed.length === 0) return [];
	const doc = createPageDoc(page.crdt);
	try {
		if (doc.getText(DOC_CONTENT).toString() !== page.content) {
			applyLocalPageText(doc, { content: page.content, title: page.title });
		}
		return resolveLiveCursorsInDoc(doc, placed);
	} finally {
		doc.destroy();
	}
}

/** The same, against a document the caller already holds, which must hold the page's text. */
export function resolveLiveCursorsInDoc(
	doc: Y.Doc,
	peers: readonly RemoteCursorSource[]
): ResolvedRemoteCursor[] {
	const length = doc.getText(DOC_CONTENT).length;
	const resolve = (encoded: string) => {
		try {
			const position = Y.createAbsolutePositionFromRelativePosition(
				Y.decodeRelativePosition(fromBase64(encoded)),
				doc
			);
			return position && position.type === doc.getText(DOC_CONTENT)
				? Math.max(0, Math.min(position.index, length))
				: null;
		} catch {
			return null;
		}
	};
	const cursors: ResolvedRemoteCursor[] = [];
	for (const peer of peers) {
		if (!peer.cursor) continue;
		const start = resolve(peer.cursor.start);
		const end = resolve(peer.cursor.end);
		if (start === null || end === null) continue;
		cursors.push({
			id: peer.id,
			name: peer.name,
			color: peer.color,
			start: Math.min(start, end),
			end: Math.max(start, end)
		});
	}
	return cursors;
}

function toBase64(value: Uint8Array) {
	let binary = '';
	for (const byte of value) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function fromBase64(value: string) {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
