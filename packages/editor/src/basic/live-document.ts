import {
	OUTSIDE_CODE,
	classifyLine,
	countWords,
	isBlankLine,
	sameCodeState,
	sameDrawing,
	toEditorLine,
	type CodeState,
	type LineInfo
} from './line-model.ts';
import { LineTree, type TreeLine } from './line-tree.ts';
import {
	buildDocument,
	renderEditorLine,
	renderSelectionHtml,
	type EditorDocument
} from './parser.ts';

/**
 * The page as the editor holds it: its text, its lines in a `LineTree`, and one element per line.
 *
 * An edit replaces a span of text. Only the lines that span touches are re-read and redrawn,
 * plus the lines below for as long as a code fence the edit opened or closed changes them. So
 * typing a letter on a long page, or pasting a hundred thousand lines, costs work for the
 * changed lines only: nothing here goes over the whole page except the first draw, a full
 * re-read after a native edit the editor cannot follow line by line, and exports.
 *
 * Finding a line, its number or its start is a tree walk of about log(lines) steps, and the
 * counts under the page (words, characters, paragraphs, lines) are kept in the tree.
 */

export interface DocLine extends TreeLine {
	id: number;
	info: LineInfo;
	/** Whether a code fence is open after this line. */
	after: CodeState;
	element: HTMLElement | null;
}

/** A replaced span, in the coordinates of the text before the edit. */
export interface TextEdit {
	from: number;
	to: number;
	insert: string;
}

export interface DocumentStats {
	words: number;
	characters: number;
	paragraphs: number;
	lines: number;
}

let nextLineId = 0;
const lineOfElement = new WeakMap<Element, DocLine>();

export class LiveDocument {
	text: string;
	readonly tree: LineTree<DocLine>;
	private root: HTMLElement | null = null;
	private full: EditorDocument | null = null;
	/** Elements drawn by the last edit, for the editor to load pictures in. */
	created: HTMLElement[] = [];

	constructor(rawText: string) {
		this.text = normalizeLineBreaks(rawText);
		const lines: DocLine[] = [];
		let state = OUTSIDE_CODE;
		for (const text of this.text.split('\n')) {
			const line = makeLine(text, state);
			state = line.after;
			lines.push(line);
		}
		this.tree = new LineTree(lines);
	}

	/** Draws every line into `root`, replacing what it held. Once per page shown. */
	mount(root: HTMLElement) {
		this.root = root;
		root.textContent = '';
		const lines = [...this.tree.all()];
		root.append(drawLines(lines));
		this.created = lines.map((line) => line.element!);
	}

	get length() {
		return this.text.length;
	}

	stats(): DocumentStats {
		return {
			words: this.tree.words,
			characters: this.text.length,
			paragraphs: this.tree.paragraphs,
			lines: this.text.length === 0 ? 0 : this.tree.count
		};
	}

	/**
	 * The whole page parsed into blocks, for exports. Parses the page once per version of the
	 * text, and only when asked.
	 */
	document(): EditorDocument {
		if (this.full?.text !== this.text) this.full = buildDocument(this.text);
		return this.full;
	}

	/**
	 * Moves the page to `next`, as one replaced span. Comparing the two texts is a native string
	 * compare; only the lines in the changed span are re-read and redrawn. Returns the span, or
	 * null when nothing changed.
	 */
	setText(next: string, hint?: number): TextEdit | null {
		const edit = diffText(this.text, normalizeLineBreaks(next), hint);
		if (!edit) {
			this.created = [];
			return null;
		}
		this.apply(edit);
		return edit;
	}

	/** Replaces `from`–`to` of the current text with `insert`. */
	apply(edit: TextEdit, options: { draw?: boolean } = {}) {
		const draw = options.draw ?? true;
		const insert = normalizeLineBreaks(edit.insert);
		const from = clamp(edit.from, this.text.length);
		const to = clamp(Math.max(edit.to, from), this.text.length);
		const first = this.tree.at(from);
		const last = to === from ? first : this.tree.at(to);
		// The new lines come from the edited lines' own text, never from slicing the whole page.
		const texts = (
			first.line.text.slice(0, from - first.start) +
			insert +
			last.line.text.slice(to - last.start)
		).split('\n');
		this.text = this.text.slice(0, from) + insert + this.text.slice(to);
		this.created = [];

		const before = first.index > 0 ? this.tree.previous(first.line)!.after : OUTSIDE_CODE;
		// The code state that used to follow the edited lines, to know where the change stops.
		let oldAfter = last.line.after;
		const redraws: DocLine[] = [];
		let lastLine: DocLine;
		if (first.index === last.index && texts.length === 1) {
			// One line edited in place: it keeps its record, and only its own totals change.
			lastLine = first.line;
			lastLine.text = texts[0]!;
			refreshLine(lastLine, before);
			this.tree.changed(lastLine);
			redraws.push(lastLine);
		} else {
			const lines: DocLine[] = [];
			let state = before;
			for (const text of texts) {
				const line = makeLine(text, state);
				state = line.after;
				lines.push(line);
			}
			const removed: DocLine[] = [];
			for (let line: DocLine | null = first.line; line; line = this.tree.next(line)) {
				removed.push(line);
				if (line === last.line) break;
			}
			const following = this.tree.next(last.line);
			this.tree.replace(first.index, last.index - first.index + 1, lines);
			lastLine = lines.at(-1)!;
			for (const line of removed) {
				line.element?.remove();
				if (line.element) this.stale.delete(line);
				line.element = null;
			}
			if (this.root) {
				const drawn = drawLines(lines);
				const anchor = following?.element ?? null;
				if (anchor) this.root.insertBefore(drawn, anchor);
				else this.root.append(drawn);
				this.created.push(...lines.map((line) => line.element!));
			}
		}

		// A fence opened or closed by the edit changes the lines below it, until the code state
		// before a line is what it was.
		let state = lastLine.after;
		for (
			let line = this.tree.next(lastLine);
			line && !sameCodeState(state, oldAfter);
			line = this.tree.next(line)
		) {
			const previousInfo = line.info;
			oldAfter = line.after;
			refreshLine(line, state);
			state = line.after;
			if (!sameDrawing(previousInfo, line.info)) redraws.push(line);
		}
		for (const line of redraws) {
			if (draw) this.redraw(line);
			else this.stale.add(line);
		}
	}

	/**
	 * Lines whose element the browser edited itself, as during a composition, and which are
	 * drawn again once it ends.
	 */
	readonly stale = new Set<DocLine>();

	/**
	 * Draws the lines a native edit left as the browser made them, changing only what is drawn
	 * differently. Returns whether any text was drawn again, which moves the browser's caret.
	 *
	 * Plain typing changes nothing here. That matters beyond speed: a phone's keyboard follows the
	 * word it may correct, and dictation the phrase it may revise, by the text node they are in.
	 */
	redrawStale(): boolean {
		const lines = [...this.stale];
		this.stale.clear();
		this.created = [];
		let redrawn = false;
		for (const line of lines) if (line.leaf && this.refresh(line)) redrawn = true;
		return redrawn;
	}

	/** Brings a line's element up to date in place. Returns whether its text was drawn again. */
	private refresh(line: DocLine): boolean {
		const { element } = line;
		if (!element?.parentNode) {
			this.redraw(line);
			return true;
		}
		const drawn = parseLine(line);
		for (const { name } of [...element.attributes]) {
			if (!drawn.hasAttribute(name)) element.removeAttribute(name);
		}
		for (const { name, value } of drawn.attributes) {
			if (element.getAttribute(name) !== value) element.setAttribute(name, value);
		}
		if (sameContent(element, drawn)) return false;
		element.replaceChildren(...drawn.childNodes);
		this.created.push(element);
		return true;
	}

	/**
	 * Undoes what the browser did to the editor's elements, for an edit the editor makes itself
	 * after letting the browser go first. Reads the lines it touched from its mutation records.
	 */
	discardNativeEdit(records: MutationRecord[]) {
		const root = this.root;
		if (!root) return;
		const touched = new Set<DocLine>();
		const note = (node: Node) => {
			const element = node instanceof Element ? node : node.parentElement;
			const line = this.lineOf(element?.closest('.line') ?? null);
			if (line?.leaf) touched.add(line);
		};
		for (const record of records) {
			if (record.target !== root) note(record.target);
			for (const node of record.removedNodes) note(node);
			for (const node of record.addedNodes) {
				const line = node instanceof Element ? this.lineOf(node) : null;
				// A line the browser added, such as the second half of one it split.
				if (node.parentNode === root && line?.element !== node) root.removeChild(node);
			}
		}
		// From the last line up, so the line below each one is in place to insert before.
		const ordered = [...touched].sort(
			(left, right) => this.tree.indexOf(right) - this.tree.indexOf(left)
		);
		this.created = [];
		for (const line of ordered) this.redraw(line);
		if (root.childNodes.length !== this.tree.count) this.mount(root);
	}

	/** Draws a line again in place, as after its text or its code state changed. */
	redraw(line: DocLine) {
		if (!this.root) return;
		const element = drawLine(line);
		if (line.element?.parentNode) line.element.replaceWith(element);
		else {
			const following = this.tree.next(line)?.element ?? null;
			if (following) this.root.insertBefore(element, following);
			else this.root.append(element);
		}
		line.element = element;
		this.created.push(element);
	}

	/** The line an element of the editor draws, if it is one of this page's lines. */
	lineOf(element: Element | null): DocLine | null {
		return element ? (lineOfElement.get(element) ?? null) : null;
	}

	/** Where a line starts in the text. */
	startOf(line: DocLine) {
		return this.tree.startOf(line);
	}

	/** The line holding a text offset, its number and its start. */
	at(offset: number) {
		return this.tree.at(offset);
	}

	/**
	 * Copied text as HTML. Parses only the lines from the start of the list or code block the
	 * selection begins in to where it ends, so copying from a long page reads just that part.
	 */
	selectionHtml(start: number, end: number) {
		if (start >= end) return '';
		const region = this.region(start, end);
		const part = buildDocument(this.text.slice(region.start, region.end));
		return renderSelectionHtml(part, start - region.start, end - region.start);
	}

	/**
	 * The smallest run of whole lines around `start`–`end` that parses the same on its own as in
	 * the page: it starts after a paragraph or heading line (which no list or code block crosses)
	 * and ends before one past `end`. Lists are numbered within such a run.
	 */
	region(start: number, end: number) {
		const from = this.regionStart(start);
		let last = this.tree.at(end).line;
		for (let below = this.tree.next(last); below; below = this.tree.next(below)) {
			if (isBoundary(below)) break;
			last = below;
		}
		return { start: from, end: this.tree.startOf(last) + last.text.length };
	}

	/** Where the run of list and code lines holding `offset` starts, for renumbering lists. */
	regionStart(offset: number) {
		let first = this.tree.at(offset).line;
		for (let above = this.tree.previous(first); above; above = this.tree.previous(above)) {
			if (isBoundary(above)) break;
			first = above;
		}
		return this.tree.startOf(first);
	}

	/**
	 * Takes the browser's own line elements as this page's, after a native edit the editor
	 * re-read whole. Returns false when they do not match the lines one to one.
	 */
	adopt(root: HTMLElement) {
		const elements = root.querySelectorAll<HTMLElement>('.line');
		if (elements.length !== this.tree.count) return false;
		this.root = root;
		let index = 0;
		for (const line of this.tree.all()) {
			const element = elements[index++]!;
			line.element = element;
			lineOfElement.set(element, line);
		}
		return true;
	}
}

/** A line no list or code block reaches across: plain text or a heading, outside code. */
function isBoundary(line: DocLine) {
	return line.info.kind === 'paragraph' || line.info.kind === 'heading';
}

function makeLine(text: string, before: CodeState): DocLine {
	const { info, after } = classifyLine(text, before);
	return {
		id: nextLineId++,
		text,
		info,
		after,
		words: countWords(text),
		blank: isBlankLine(text),
		element: null,
		leaf: null
	};
}

function refreshLine(line: DocLine, before: CodeState) {
	const { info, after } = classifyLine(line.text, before);
	line.info = info;
	line.after = after;
	line.words = countWords(line.text);
	line.blank = isBlankLine(line.text);
}

function lineHtml(line: DocLine) {
	return renderEditorLine(toEditorLine(`line-${line.id}`, line.text, line.info));
}

function parseLine(line: DocLine): HTMLElement {
	const template = document.createElement('template');
	template.innerHTML = lineHtml(line);
	return template.content.firstElementChild as HTMLElement;
}

function drawLine(line: DocLine): HTMLElement {
	const element = parseLine(line);
	lineOfElement.set(element, line);
	return element;
}

/** Whether two elements hold the same nodes, however the browser split their text. */
function sameContent(element: HTMLElement, drawn: HTMLElement) {
	const copy = element.cloneNode(true);
	copy.normalize();
	if (copy.childNodes.length !== drawn.childNodes.length) return false;
	return Array.from(drawn.childNodes).every((node, index) =>
		node.isEqualNode(copy.childNodes[index]!)
	);
}

/** Draws many lines with one HTML parse, which is far cheaper than one parse per line. */
function drawLines(lines: DocLine[]): DocumentFragment {
	const template = document.createElement('template');
	const html: string[] = new Array(lines.length);
	for (let index = 0; index < lines.length; index += 1) html[index] = lineHtml(lines[index]!);
	template.innerHTML = html.join('');
	// Walked by sibling, which is constant time per line in every browser.
	let element = template.content.firstElementChild as HTMLElement | null;
	for (let index = 0; index < lines.length && element; index += 1) {
		lines[index]!.element = element;
		lineOfElement.set(element, lines[index]!);
		element = element.nextElementSibling as HTMLElement | null;
	}
	return template.content;
}

export function normalizeLineBreaks(text: string) {
	return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/**
 * The one span where `next` differs from `previous`. Compares in blocks with native string
 * equality, then narrows down inside the block that differs, so a long page costs a memory
 * compare, not a character-by-character loop. Never splits a surrogate pair.
 */
export function diffText(previous: string, next: string, hint?: number): TextEdit | null {
	if (previous === next) return null;
	const limit = Math.min(previous.length, next.length);
	// Where the caret was: an edit almost always starts there, so one compare of everything
	// before it usually settles the prefix.
	const start =
		hint !== undefined &&
		hint > 0 &&
		hint <= limit &&
		previous.slice(0, hint) === next.slice(0, hint)
			? hint
			: 0;
	let prefix = commonPrefix(previous, next, limit, start);
	if (prefix > 0 && isHighSurrogate(previous.charCodeAt(prefix - 1))) prefix -= 1;
	let suffix = commonSuffix(previous, next, limit - prefix);
	if (suffix > 0 && isLowSurrogate(previous.charCodeAt(previous.length - suffix))) suffix -= 1;
	return {
		from: prefix,
		to: previous.length - suffix,
		insert: next.slice(prefix, next.length - suffix)
	};
}

const BLOCK = 1024;

function commonPrefix(left: string, right: string, limit: number, from = 0) {
	let index = from;
	while (
		index + BLOCK <= limit &&
		left.slice(index, index + BLOCK) === right.slice(index, index + BLOCK)
	) {
		index += BLOCK;
	}
	while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
	return index;
}

function commonSuffix(left: string, right: string, limit: number) {
	// Everything after the edit usually matches: one compare settles it.
	if (limit > 0 && left.slice(left.length - limit) === right.slice(right.length - limit)) {
		return limit;
	}
	let count = 0;
	while (
		count + BLOCK <= limit &&
		left.slice(left.length - count - BLOCK, left.length - count) ===
			right.slice(right.length - count - BLOCK, right.length - count)
	) {
		count += BLOCK;
	}
	while (
		count < limit &&
		left.charCodeAt(left.length - 1 - count) === right.charCodeAt(right.length - 1 - count)
	) {
		count += 1;
	}
	return count;
}

function clamp(value: number, max: number) {
	return Math.max(0, Math.min(value, max));
}

function isHighSurrogate(code: number) {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number) {
	return code >= 0xdc00 && code <= 0xdfff;
}
