import type * as Y from 'yjs';
import type { Variant } from './main';
import { LiveDocument, diffText, type DocLine } from '../../../../packages/editor/src/basic/live-document';
import { applyEnterKey } from '../../../../packages/editor/src/basic/commands';
import { pasteText } from '../../../../packages/editor/src/basic/clipboard';
import { lineHtml } from './draw';
import { endOf } from './now';

const MARGIN = 40;
const ROW = 30.6;
const COLUMNS = 66;
const CHUNK = 256;

/**
 * A throwaway sketch of drawing only the lines around the screen, on Blank's own line tree: an
 * empty box above and below stands for the rest. Enough to time it: typing, Enter, paste,
 * scrolling. Not selection across hidden lines, undo, vim or the rest.
 */
export function mountWindow(target: HTMLElement, shared: Y.Text): Variant {
	const live = new LiveDocument(shared.toString());
	const editor = document.createElement('div');
	editor.className = 'plain editable';
	editor.contentEditable = 'true';
	editor.setAttribute('role', 'textbox');
	const above = document.createElement('div');
	const below = document.createElement('div');
	above.contentEditable = below.contentEditable = 'false';
	target.append(editor);
	editor.append(above, below);
	const lineOf = new WeakMap<Element, DocLine>();
	const elementOf = new WeakMap<DocLine, HTMLElement>();
	let first = 0;
	let last = 0;
	/** Heights of runs of lines; the shipped one would keep them in the tree. */
	let chunks: number[] = [];
	const guess = (line: DocLine) => Math.max(1, Math.ceil(line.text.length / COLUMNS)) * ROW;
	function measureAll() {
		chunks = [];
		let index = 0;
		for (const line of live.tree.all()) {
			chunks[Math.floor(index / CHUNK)] = (chunks[Math.floor(index / CHUNK)] ?? 0) + guess(line);
			index += 1;
		}
	}
	measureAll();
	const topOf = (index: number) => {
		let top = 0;
		const chunk = Math.floor(index / CHUNK);
		for (let at = 0; at < chunk; at += 1) top += chunks[at]!;
		for (let at = chunk * CHUNK; at < index; at += 1) top += guess(live.tree.get(at));
		return top;
	};
	const lineAt = (y: number) => {
		let chunk = 0;
		let top = 0;
		while (chunk < chunks.length - 1 && top + chunks[chunk]! < y) top += chunks[chunk++]!;
		let index = chunk * CHUNK;
		while (index < live.tree.count - 1 && top + guess(live.tree.get(index)) < y) top += guess(live.tree.get(index++));
		return index;
	};
	function make(from: number, to: number) {
		const template = document.createElement('template');
		const lines: DocLine[] = [];
		for (let line: DocLine | null = from < to ? live.tree.get(from) : null; line && lines.length < to - from; line = live.tree.next(line)) lines.push(line);
		template.innerHTML = lines.map(lineHtml).join('');
		[...template.content.children].forEach((element, index) => {
			lineOf.set(element, lines[index]!);
			elementOf.set(lines[index]!, element as HTMLElement);
		});
		return template.content;
	}
	/** Draws lines `from` to `to`, keeping the ones already drawn. */
	function draw(from: number, to: number, fresh = false) {
		if (fresh || from >= last || to <= first) {
			while (above.nextSibling !== below) above.nextSibling!.remove();
			above.after(make(from, to));
		} else {
			for (; first < from; first += 1) above.nextSibling!.remove();
			for (; last > to; last -= 1) below.previousSibling!.remove();
			if (from < first) above.after(make(from, first));
			if (to > last) below.before(make(last, to));
		}
		first = from;
		last = to;
		above.style.height = `${topOf(from)}px`;
		below.style.height = `${topOf(live.tree.count) - topOf(to)}px`;
	}
	function follow(fresh = false) {
		const y = Math.max(0, scrollY - 32);
		const from = lineAt(y);
		const to = lineAt(y + innerHeight);
		if (!fresh && from - 8 >= first - (first === 0 ? 8 : 0) && Math.min(to + 8, live.tree.count) <= last) return;
		draw(Math.max(0, from - MARGIN), Math.min(live.tree.count, to + 1 + MARGIN), fresh);
	}
	document.addEventListener('scroll', () => follow(), { passive: true });
	follow(true);

	const caret = () => {
		const selection = getSelection()!;
		const node = selection.focusNode!;
		const element = (node instanceof Element ? node : node.parentElement!).closest<HTMLElement>('.line')!;
		const range = document.createRange();
		range.selectNodeContents(element);
		range.setEnd(node, selection.focusOffset);
		return { line: lineOf.get(element)!, element, column: range.toString().length };
	};
	const place = (offset: number) => {
		const { line, start } = live.at(offset);
		const walker = document.createTreeWalker(elementOf.get(line)!, NodeFilter.SHOW_TEXT);
		let rest = offset - start;
		while (walker.nextNode()) {
			const node = walker.currentNode as Text;
			if (rest <= node.length) return void getSelection()!.collapse(node, rest);
			rest -= node.length;
		}
		getSelection()!.collapse(elementOf.get(line)!, 0);
	};
	const share = (edit: { from: number; to: number; insert: string }) =>
		shared.doc!.transact(() => {
			if (edit.to > edit.from) shared.delete(edit.from, edit.to - edit.from);
			if (edit.insert) shared.insert(edit.from, edit.insert);
		});
	editor.addEventListener('input', () => {
		const { line, element, column } = caret();
		const change = diffText(line.text, element.textContent!);
		if (!change) return;
		const start = live.startOf(line);
		const edit = { from: start + change.from, to: start + change.to, insert: change.insert };
		live.apply(edit, { draw: false });
		live.stale.clear();
		share(edit);
		const next = make(live.tree.indexOf(line), live.tree.indexOf(line) + 1).firstElementChild!;
		element.normalize();
		if (element.isEqualNode(next)) {
			lineOf.set(element, line);
			elementOf.set(line, element);
		} else {
			element.replaceWith(next);
			place(start + column);
		}
	});
	function change(text: string, at: number) {
		const edit = live.setText(text, at)!;
		share(edit);
		if (edit.insert.length > 2000) measureAll();
		else chunks[Math.floor(live.at(at).index / CHUNK)]! += ROW;
		follow(true);
	}
	editor.addEventListener('beforeinput', (event) => {
		if (event.inputType !== 'insertParagraph') return;
		event.preventDefault();
		const { line, column } = caret();
		const at = live.startOf(line) + column;
		const next = applyEnterKey(live.text, { start: at, end: at });
		change(next.text, at);
		place(next.selectionStart);
	});
	editor.addEventListener('paste', (event) => {
		event.preventDefault();
		const { line, column } = caret();
		const at = live.startOf(line) + column;
		const next = pasteText(live.text, { start: at, end: at }, event.clipboardData!.getData('text/plain'));
		change(next.text, at);
	});
	return {
		caretAt(line) {
			scrollTo(0, topOf(line) - innerHeight / 2);
			follow();
			endOf(elementOf.get(live.tree.get(line))!);
		},
		text: () => live.text
	};
}
