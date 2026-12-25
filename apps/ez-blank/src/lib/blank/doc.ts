import * as Y from 'yjs';
import {
	derivePageTitle,
	MAX_TITLE_LENGTH
} from '../../../../../packages/editor/src/basic/page-title.ts';

export {
	derivePageTitle,
	MAX_TITLE_LENGTH,
	UNTITLED_PAGE
} from '../../../../../packages/editor/src/basic/page-title.ts';

/**
 * A page is one Yjs document with two texts. `content` is the page text. `title` is a custom
 * title, or empty while the title follows the first meaningful line of the text. The Worker validates the
 * same shape (apps/api/src/pages/crdt.ts), so nothing else may be added to the document.
 */
export const DOC_CONTENT = 'content';
export const DOC_TITLE = 'title';

export interface PageText {
	title: string;
	content: string;
}

export interface TextSelection {
	selectionStart: number;
	selectionEnd: number;
}

/** Two encoded Yjs positions in the page text: where a selection starts and ends. */
export interface EncodedCursor {
	start: string;
	end: string;
}

export interface CursorPeer {
	id: string;
	name: string;
	color: string;
	cursor: EncodedCursor | null;
}

export interface ResolvedCursor {
	id: string;
	name: string;
	color: string;
	start: number;
	end: number;
}

/** A new page document. The id is given because Yjs draws a random one slowly, page after page. */
export function newPageDoc(id = ''): Y.Doc {
	return new Y.Doc({ gc: true, guid: id });
}

/** The page's text and title. `known`, when given, is the text as already known. */
export function readPageText(doc: Y.Doc, known: string | null = null): PageText {
	const content = known ?? doc.getText(DOC_CONTENT).toString();
	const customTitle = doc.getText(DOC_TITLE).toString().trim();
	return { content, title: customTitle.slice(0, MAX_TITLE_LENGTH) || derivePageTitle(content) };
}

/** Records the editor's new text as this tab's edit. */
export function setPageContent(doc: Y.Doc, content: string, origin: unknown) {
	doc.transact(() => applyTextDiff(doc.getText(DOC_CONTENT), content), origin);
}

/**
 * Records one replaced span of the page text as this tab's edit: what the editor reports after
 * each input. Touches only that span, however long the page is.
 */
export function applyTextSpan(
	doc: Y.Doc,
	edit: { from: number; to: number; insert: string },
	origin: unknown
) {
	const text = doc.getText(DOC_CONTENT);
	doc.transact(() => {
		if (edit.to > edit.from) text.delete(edit.from, edit.to - edit.from);
		if (edit.insert) text.insert(edit.from, edit.insert);
	}, origin);
}

/** Sets a custom title, or clears it when it matches the derived title. */
export function setPageTitle(doc: Y.Doc, title: string, origin: unknown) {
	const content = doc.getText(DOC_CONTENT).toString();
	const trimmed = title.trim().slice(0, MAX_TITLE_LENGTH);
	const custom = !trimmed || trimmed === derivePageTitle(content) ? '' : trimmed;
	doc.transact(() => applyTextDiff(doc.getText(DOC_TITLE), custom), origin);
}

/**
 * Applies `next` to a Y.Text as one prefix/suffix replacement. The editor reports whole text
 * after each input, and one input changes one contiguous span, so this records exactly that
 * span and keeps concurrent edits elsewhere intact.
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

/** A selection that follows the text it points at while other edits arrive. */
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

/** A selection as document positions every collaborator can resolve. */
export function encodeCursor(doc: Y.Doc, selection: TextSelection): EncodedCursor {
	const text = doc.getText(DOC_CONTENT);
	const encode = (index: number) =>
		toBase64(
			Y.encodeRelativePosition(
				Y.createRelativePositionFromTypeIndex(text, clamp(index, text.length))
			)
		);
	return { start: encode(selection.selectionStart), end: encode(selection.selectionEnd) };
}

/** Where collaborators' selections are in this document. Unknown positions are left out. */
export function resolveCursors(doc: Y.Doc, peers: readonly CursorPeer[]): ResolvedCursor[] {
	const text = doc.getText(DOC_CONTENT);
	const resolve = (encoded: string) => {
		try {
			const position = Y.createAbsolutePositionFromRelativePosition(
				Y.decodeRelativePosition(fromBase64(encoded)),
				doc
			);
			return position && position.type === text ? clamp(position.index, text.length) : null;
		} catch {
			return null;
		}
	};
	const cursors: ResolvedCursor[] = [];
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

export function toBase64(value: Uint8Array) {
	let binary = '';
	for (let offset = 0; offset < value.length; offset += 0x8000) {
		binary += String.fromCharCode(...value.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

export function fromBase64(value: string) {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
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
