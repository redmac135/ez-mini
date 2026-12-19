import * as Y from 'yjs';

/**
 * A page is one Yjs document with two texts. `content` is the page text. `title` is a custom
 * title, or empty while the title follows the first meaningful line of the text. The Worker validates the
 * same shape (apps/api/src/pages/crdt.ts), so nothing else may be added to the document.
 */
export const DOC_CONTENT = 'content';
export const DOC_TITLE = 'title';
export const UNTITLED_PAGE = 'Untitled';
export const MAX_TITLE_LENGTH = 48;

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

export function newPageDoc(): Y.Doc {
	return new Y.Doc({ gc: true });
}

export function derivePageTitle(content: string): string {
	let inFence = false;
	for (const rawLine of content.split(/\r\n?|\n/)) {
		let line = rawLine.trim();
		if (/^(`{3,}|~{3,})(?:\s*\S.*)?$/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (!inFence) {
			if (/^#{1,6}(?:\s+|$)/.test(line)) {
				line = line.replace(/^#{1,6}(?:\s+|$)/, '').replace(/\s+#+\s*$/, '');
			}
			line = line.replace(/(`+)(.+?)\1/g, '$2');
			for (let i = 0; i < 3; i += 1) {
				line = line.replace(/(\*{1,3}|_{1,3})(?=\S)(.+?\S|\S)\1/g, '$2');
			}
		}
		line = line.trim().replace(/\s+/g, ' ');
		if (line) return line.slice(0, MAX_TITLE_LENGTH);
	}
	return UNTITLED_PAGE;
}

export function readPageText(doc: Y.Doc): PageText {
	const content = doc.getText(DOC_CONTENT).toString();
	const customTitle = doc.getText(DOC_TITLE).toString().trim();
	return { content, title: customTitle.slice(0, MAX_TITLE_LENGTH) || derivePageTitle(content) };
}

/** Records the editor's new text as this tab's edit. */
export function setPageContent(doc: Y.Doc, content: string, origin: unknown) {
	doc.transact(() => applyTextDiff(doc.getText(DOC_CONTENT), content), origin);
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
