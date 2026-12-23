import type { LiveDocument } from './live-document.ts';
import type { EditorDocument } from './parser.ts';

/**
 * Converts between text offsets and places in the editor's DOM. Each lookup finds its line
 * through the document's line tree and then walks that one line's DOM, so it costs the same on
 * a page of ten lines as on a page of a hundred thousand.
 */

export function getTextOffset(
	editor: HTMLDivElement,
	doc: LiveDocument
): { start: number; end: number } {
	const selection = window.getSelection();
	if (!selection || selection.rangeCount === 0) {
		return { start: 0, end: 0 };
	}

	const range = selection.getRangeAt(0);
	return {
		start: countOffset(editor, doc, range.startContainer, range.startOffset),
		end: countOffset(editor, doc, range.endContainer, range.endOffset)
	};
}

export function restoreTextOffset(
	editor: HTMLDivElement,
	doc: LiveDocument,
	start: number,
	end: number
) {
	const selection = window.getSelection();
	if (!selection) return;

	const startPosition = resolvePosition(editor, doc, start);
	const endPosition = resolvePosition(editor, doc, end);
	if (!startPosition || !endPosition) return;

	const range = document.createRange();
	range.setStart(startPosition.node, startPosition.offset);
	range.setEnd(endPosition.node, endPosition.offset);
	selection.removeAllRanges();
	selection.addRange(range);
}

/** A DOM range over text offsets in the editor, or null when the text is not rendered. */
export function createTextRange(
	editor: HTMLDivElement,
	doc: LiveDocument,
	start: number,
	end: number
): Range | null {
	const startPosition = resolvePosition(editor, doc, start);
	const endPosition = resolvePosition(editor, doc, end);
	if (!startPosition || !endPosition) return null;
	try {
		const range = document.createRange();
		range.setStart(startPosition.node, startPosition.offset);
		range.setEnd(endPosition.node, endPosition.offset);
		return range;
	} catch {
		return null;
	}
}

/** The rendered line holding a text offset. */
export function getLineElementAt(doc: LiveDocument, offset: number): HTMLElement | null {
	return doc.at(offset).line.element;
}

/** The text the browser shows, line by line. For re-reading the page after a native edit. */
export function extractText(editor: HTMLDivElement): string {
	const lines = Array.from(editor.querySelectorAll<HTMLElement>('.line'));
	return lines.map((line) => line.textContent ?? '').join('\n');
}

/** The text offset of a boundary between the editor's lines, for a parsed whole document. */
export function getEditorContainerOffset(
	documentModel: EditorDocument,
	childOffset: number
): number {
	if (childOffset <= 0 || documentModel.lines.length === 0) {
		return 0;
	}

	if (childOffset >= documentModel.lines.length) {
		return documentModel.text.length;
	}

	return documentModel.lines[childOffset]?.range.start ?? documentModel.text.length;
}

function countOffset(
	editor: HTMLDivElement,
	doc: LiveDocument,
	node: Node,
	offset: number
): number {
	if (node === editor) {
		// A boundary between lines, as a select-all gives. The child after it is a line.
		if (offset <= 0) return 0;
		const child = editor.childNodes[offset];
		const line = child instanceof Element ? doc.lineOf(child) : null;
		return line ? doc.startOf(line) : doc.length;
	}

	const lineElement = getLineElement(node);
	const line = doc.lineOf(lineElement);
	if (!lineElement || !line) return doc.length;
	return doc.startOf(line) + textOffsetWithin(lineElement, node, offset);
}

function textOffsetWithin(root: Node, target: Node, targetOffset: number): number {
	try {
		const range = document.createRange();
		range.selectNodeContents(root);
		range.setEnd(target, targetOffset);
		return range.toString().length;
	} catch {
		return 0;
	}
}

function resolvePosition(
	editor: HTMLDivElement,
	doc: LiveDocument,
	offset: number
): { node: Node; offset: number } | null {
	const { line, start } = doc.at(offset);
	if (!line.element) return doc.length === 0 ? { node: editor, offset: 0 } : null;
	const localOffset = Math.max(0, Math.min(offset - start, line.text.length));
	return findTextPosition(line.element, localOffset);
}

function findTextPosition(root: Node, offset: number): { node: Node; offset: number } {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	let remaining = offset;

	while (walker.nextNode()) {
		const textNode = walker.currentNode as Text;
		if (remaining <= textNode.length) {
			return { node: textNode, offset: remaining };
		}
		remaining -= textNode.length;
	}

	return { node: root, offset: Math.min(offset, root.childNodes.length) };
}

function getLineElement(node: Node): HTMLElement | null {
	if (node.nodeType === Node.ELEMENT_NODE) {
		return (node as Element).closest('.line') as HTMLElement | null;
	}

	return node.parentElement?.closest('.line') as HTMLElement | null;
}
