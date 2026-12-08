import * as Y from 'yjs';
import { derivePageTitle } from '../core/session';
import type { PageCrdtState } from '../persistence/records';

// Must match the Worker (apps/api/src/pages/crdt.ts). `title` holds a custom title, or
// stays empty while the title follows the first line of the text.
const DOC_CONTENT = 'content';
const DOC_TITLE = 'title';
const LOCAL_ORIGIN = 'local';

export interface PageText {
	content: string;
	title: string;
}

export interface TextSelection {
	selectionStart: number;
	selectionEnd: number;
}

export function createPageDoc(crdt?: PageCrdtState | null) {
	const doc = new Y.Doc({ gc: true });
	if (crdt) Y.applyUpdate(doc, crdt.state);
	return doc;
}

export function readPageText(doc: Y.Doc): PageText {
	const content = doc.getText(DOC_CONTENT).toString();
	const customTitle = doc.getText(DOC_TITLE).toString().trim();
	return { content, title: customTitle.slice(0, 48) || derivePageTitle(content) };
}

/** Records the difference between the document and the local page as local edits. */
export function applyLocalPageText(doc: Y.Doc, page: PageText) {
	const customTitle = page.title === derivePageTitle(page.content) ? '' : page.title;
	doc.transact(() => {
		applyTextDiff(doc.getText(DOC_CONTENT), page.content);
		applyTextDiff(doc.getText(DOC_TITLE), customTitle);
	}, LOCAL_ORIGIN);
}

export function applyRemoteUpdate(doc: Y.Doc, update: Uint8Array) {
	Y.applyUpdate(doc, update);
}

/** What the server is known to have: its state vector and its deleted items. */
export type ServerMark = Pick<PageCrdtState, 'serverVector' | 'serverDeletes'>;

export function markServerState(doc: Y.Doc): Required<ServerMark> {
	return {
		serverVector: Y.encodeStateVector(doc),
		serverDeletes: Y.encodeSnapshot(
			Y.createSnapshot(Y.createDeleteSetFromStructStore(doc.store), new Map())
		)
	};
}

/** Local changes the server does not have yet, or null when there are none. */
export function encodePendingUpdate(doc: Y.Doc, server: ServerMark): Uint8Array | null {
	return hasPendingChanges(doc, server) ? Y.encodeStateAsUpdate(doc, server.serverVector) : null;
}

/**
 * True when the document has an insert past the server's state vector, or a delete the
 * server does not have. Deletes never move the state vector, so both are checked. A
 * mark saved without deletes treats every local delete as pending; re-sending is harmless.
 */
export function hasPendingChanges(doc: Y.Doc, server: ServerMark) {
	const vector = Y.decodeStateVector(server.serverVector);
	for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(doc))) {
		if (clock > (vector.get(client) ?? 0)) return true;
	}
	const known = server.serverDeletes ? Y.decodeSnapshot(server.serverDeletes).ds.clients : null;
	for (const [client, items] of Y.createDeleteSetFromStructStore(doc.store).clients) {
		const ranges = [...(known?.get(client) ?? [])].sort((a, b) => a.clock - b.clock);
		for (const item of items) {
			let covered = item.clock;
			const end = item.clock + item.len;
			for (const range of ranges) {
				if (range.clock > covered || covered >= end) break;
				covered = Math.max(covered, range.clock + range.len);
			}
			if (covered < end) return true;
		}
	}
	return false;
}

export function snapshotPageDoc(doc: Y.Doc, server: ServerMark, serverSeq: string) {
	return {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: server.serverVector.slice(),
		...(server.serverDeletes && { serverDeletes: server.serverDeletes.slice() }),
		serverSeq
	} satisfies PageCrdtState;
}

export function encodeDocState(doc: Y.Doc) {
	return Y.encodeStateAsUpdate(doc);
}

/** Selection anchors that follow the text they point at through remote edits. */
export function anchorSelection(doc: Y.Doc, selection: TextSelection) {
	const text = doc.getText(DOC_CONTENT);
	const start = clamp(selection.selectionStart, text.length);
	const end = clamp(selection.selectionEnd, text.length);
	const anchors = [
		Y.createRelativePositionFromTypeIndex(text, start),
		Y.createRelativePositionFromTypeIndex(text, end)
	] as const;
	return (): TextSelection => {
		const length = text.length;
		const resolve = (anchor: Y.RelativePosition, fallback: number) =>
			clamp(Y.createAbsolutePositionFromRelativePosition(anchor, doc)?.index ?? fallback, length);
		const selectionStart = resolve(anchors[0], start);
		return { selectionStart, selectionEnd: Math.max(selectionStart, resolve(anchors[1], end)) };
	};
}

/**
 * Applies `next` to a Y.Text as one prefix/suffix replacement. This matches the
 * editor's whole-text API and keeps concurrent edits outside the changed span intact.
 */
export function applyTextDiff(text: Y.Text, next: string) {
	const previous = text.toString();
	if (previous === next) return;
	const maxPrefix = Math.min(previous.length, next.length);
	let prefix = 0;
	while (prefix < maxPrefix && previous[prefix] === next[prefix]) prefix += 1;
	// Never split a surrogate pair.
	if (prefix > 0 && isHighSurrogate(previous.charCodeAt(prefix - 1))) prefix -= 1;
	let suffix = 0;
	const maxSuffix = maxPrefix - prefix;
	while (
		suffix < maxSuffix &&
		previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
	) {
		suffix += 1;
	}
	if (suffix > 0 && isLowSurrogate(previous.charCodeAt(previous.length - suffix))) suffix -= 1;
	const deleteCount = previous.length - prefix - suffix;
	const insert = next.slice(prefix, next.length - suffix);
	if (deleteCount > 0) text.delete(prefix, deleteCount);
	if (insert) text.insert(prefix, insert);
}

function isHighSurrogate(code: number) {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number) {
	return code >= 0xdc00 && code <= 0xdfff;
}

function clamp(value: number, max: number) {
	return Math.max(0, Math.min(value, max));
}
