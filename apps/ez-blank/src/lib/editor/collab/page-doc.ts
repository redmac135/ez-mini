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
	const doc = newPageDoc();
	if (crdt) Y.applyUpdate(doc, crdt.state);
	return doc;
}

/**
 * A document that writes under a random client ID, never one in the range reserved for the
 * documents built from a page's text (see `clientIdForLineage`).
 */
export function newPageDoc() {
	const doc = new Y.Doc({ gc: true });
	if (isBootstrapClient(doc.clientID)) doc.clientID = (doc.clientID ^ 0x00010000) >>> 0;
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

export function snapshotPageDoc(
	doc: Y.Doc,
	server: ServerMark,
	serverSeq: string,
	lineage?: string
) {
	return {
		state: Y.encodeStateAsUpdate(doc),
		serverVector: server.serverVector.slice(),
		...(server.serverDeletes && { serverDeletes: server.serverDeletes.slice() }),
		serverSeq,
		...(lineage && { lineage })
	} satisfies PageCrdtState;
}

/** Prefix of the lineage of a document a tab built from the text of a page that had none. */
export const BOOTSTRAP_LINEAGE_PREFIX = 'base:';

export function isBootstrapLineage(lineage: string | undefined): lineage is string {
	return !!lineage && lineage.startsWith(BOOTSTRAP_LINEAGE_PREFIX);
}

/** Documents merge only when they were built on the same base. */
export function sameLineage(left: string | undefined, right: string | undefined) {
	return (left ?? '') === (right ?? '');
}

/** A 53-bit string hash (cyrb53). Not a security boundary; it names a base text. */
export function textHash(...parts: string[]) {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (const part of parts) {
		for (let index = 0; index < part.length; index += 1) {
			const code = part.charCodeAt(index);
			h1 = Math.imul(h1 ^ code, 2654435761);
			h2 = Math.imul(h2 ^ code, 1597334677);
		}
		// A separator, so ('ab', 'c') and ('a', 'bc') differ.
		h1 = Math.imul(h1 ^ 0xff, 2654435761);
		h2 = Math.imul(h2 ^ 0xff, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * The client ID a base's changes are written under. Reserved 0 is the server's seed; any other
 * fixed ID derived from the base is fine, and every tab derives the same one.
 */
export function clientIdForLineage(lineage: string) {
	const low = Number.parseInt(lineage.slice(-4), 16) & 0xffff;
	return ((BOOTSTRAP_CLIENT_PREFIX << 16) | low) >>> 0;
}

/** The top 16 bits of the client IDs a base built from a page's text writes under. */
const BOOTSTRAP_CLIENT_PREFIX = 0xb07e;

export function isBootstrapClient(clientId: number) {
	return clientId >>> 16 === BOOTSTRAP_CLIENT_PREFIX;
}

/**
 * Whether a document was built from a page's text in this app, not from the server's seed.
 * Normally its base is named. An older version of the app can drop the name when it merges, but
 * the base's changes stay, under client IDs only such a base uses.
 */
export function hasBootstrapBase(crdt: { lineage?: string; state: Uint8Array }) {
	if (isBootstrapLineage(crdt.lineage)) return true;
	for (const client of Y.decodeStateVector(Y.encodeStateVectorFromUpdate(crdt.state)).keys()) {
		if (isBootstrapClient(client)) return true;
	}
	return false;
}

/** True when `state` holds changes that `base` does not. */
export function stateHasChangesBeyond(base: Uint8Array, state: Uint8Array) {
	const known = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(base));
	for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVectorFromUpdate(state))) {
		if (clock > (known.get(client) ?? 0)) return true;
	}
	return false;
}

/**
 * Whether two documents grew from one base. The same name is the usual case. An older version
 * of the app rebuilds a merged document without the base's name but keeps its changes, so a
 * document that holds the base's changes under its derived client ID counts too.
 */
export function lineageCompatible(
	left: { lineage?: string; state: Uint8Array },
	right: { lineage?: string; state: Uint8Array }
) {
	if (sameLineage(left.lineage, right.lineage)) return true;
	const holdsBase = (side: { state: Uint8Array }, lineage: string | undefined) => {
		if (!isBootstrapLineage(lineage)) return false;
		const vector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(side.state));
		return (vector.get(clientIdForLineage(lineage)) ?? 0) > 0;
	};
	return holdsBase(left, right.lineage) || holdsBase(right, left.lineage);
}

/** A document with no text, which is also what the server seeds for an empty page. */
export function emptyPageCrdt(): PageCrdtState {
	const doc = newPageDoc();
	const crdt = snapshotPageDoc(doc, markServerState(doc), '0');
	doc.destroy();
	return crdt;
}

/**
 * The document for a page that has none, built from its text. Every tab that builds it from
 * the same text gets the same bytes, so two tabs starting to edit the same page together
 * agree on one base instead of each adding the page's text again.
 */
export function bootstrapPageCrdt(page: { id: string; content: string; title: string }) {
	const customTitle = page.title === derivePageTitle(page.content) ? '' : page.title;
	if (!page.content && !customTitle) return emptyPageCrdt();
	const lineage = `${BOOTSTRAP_LINEAGE_PREFIX}${textHash(page.id, page.content, customTitle)}`;
	const doc = new Y.Doc({ gc: true });
	doc.clientID = clientIdForLineage(lineage);
	applyLocalPageText(doc, page);
	const empty = new Y.Doc({ gc: true });
	const crdt = snapshotPageDoc(doc, { serverVector: Y.encodeStateVector(empty) }, '0', lineage);
	doc.destroy();
	empty.destroy();
	return crdt;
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
