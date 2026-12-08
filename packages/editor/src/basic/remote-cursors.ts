import type { EditorDocument } from './parser';
import { createTextRange, getLineElementAt } from './selection';

/** A collaborator's selection in this editor's text. `end` is where their caret is. */
export interface RemoteCursor {
	id: string;
	name: string;
	color: string;
	start: number;
	end: number;
}

export interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface MeasuredRemoteCursor {
	id: string;
	name: string;
	color: string;
	caret: Box;
	selection: Box[];
}

const COLOR = /^#[0-9a-f]{6}$/i;
const FALLBACK_COLOR = '#6b7280';

/**
 * Where to draw collaborators' carets and selections, relative to `container`. Cursors
 * whose text is not rendered are left out.
 */
export function measureRemoteCursors(
	editor: HTMLDivElement,
	container: HTMLElement,
	documentModel: EditorDocument,
	cursors: readonly RemoteCursor[]
): MeasuredRemoteCursor[] {
	if (cursors.length === 0) return [];
	const origin = container.getBoundingClientRect();
	const relative = (rect: DOMRect | Box): Box => ({
		left: rect.left - origin.left,
		top: rect.top - origin.top,
		width: rect.width,
		height: rect.height
	});
	const measured: MeasuredRemoteCursor[] = [];
	for (const cursor of cursors) {
		const caret = caretBox(editor, documentModel, cursor.end);
		if (!caret) continue;
		const selection: Box[] = [];
		if (cursor.start < cursor.end) {
			const range = createTextRange(editor, documentModel, cursor.start, cursor.end);
			for (const rect of range ? Array.from(range.getClientRects()) : []) {
				if (rect.width > 0 && rect.height > 0) selection.push(relative(rect));
			}
		}
		measured.push({
			id: cursor.id,
			name: cursor.name,
			color: COLOR.test(cursor.color) ? cursor.color : FALLBACK_COLOR,
			caret: relative(caret),
			selection
		});
	}
	return measured;
}

function caretBox(editor: HTMLDivElement, documentModel: EditorDocument, offset: number) {
	const range = createTextRange(editor, documentModel, offset, offset);
	const rects = range ? Array.from(range.getClientRects()) : [];
	const rect = rects.at(-1) ?? range?.getBoundingClientRect();
	if (rect && rect.height > 0) {
		return { left: rect.left, top: rect.top, width: 0, height: rect.height };
	}
	// An empty line has no text to measure; use the start of the line itself.
	const line = getLineElementAt(editor, documentModel, offset);
	if (!line) return null;
	const lineRect = line.getBoundingClientRect();
	const style = getComputedStyle(line);
	const padding = Number.parseFloat(style.paddingLeft) || 0;
	const indent = Number.parseFloat(style.textIndent) || 0;
	const lineHeight = Number.parseFloat(style.lineHeight) || lineRect.height;
	return {
		left: lineRect.left + padding + indent,
		top: lineRect.top,
		width: 0,
		height: Math.min(lineRect.height, lineHeight) || lineRect.height
	};
}
