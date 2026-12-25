import { mount } from 'svelte';
import type * as Y from 'yjs';
import { Editor, type LiveDocument } from '@ez/editor';
import type { Variant } from './main';

/** Blank's editor as it ships, writing each change into a Yjs text as Blank does. */
export function mountNow(target: HTMLElement, shared: Y.Text): Variant {
	let live!: LiveDocument;
	mount(Editor, {
		target,
		props: {
			initialState: { text: shared.toString(), selectionStart: 0, selectionEnd: 0 },
			onDocumentChange: (next: LiveDocument) => (live = next),
			onChange(_state: unknown, edit: { from: number; to: number; insert: string } | null) {
				if (!edit) return;
				shared.doc!.transact(() => {
					if (edit.to > edit.from) shared.delete(edit.from, edit.to - edit.from);
					if (edit.insert) shared.insert(edit.from, edit.insert);
				});
			}
		}
	});
	return {
		caretAt(line) {
			const element = live.tree.get(line).element!;
			element.scrollIntoView({ block: 'center' });
			endOf(element);
		},
		text: () => live.text
	};
}

export function endOf(element: HTMLElement) {
	(element.closest('[contenteditable=true]') as HTMLElement).focus({ preventScroll: true });
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	let node: Text | null = null;
	for (let next = walker.nextNode(); next; next = walker.nextNode()) node = next as Text;
	getSelection()!.collapse(node ?? element, node?.length ?? 0);
}
