import type * as Y from 'yjs';
import type { Variant } from './main';
import { LiveDocument } from '../../../../packages/editor/src/basic/live-document';
import { lineHtml } from './draw';
import { endOf } from './now';

const GROUP = 64;
/**
 * Every line still in the page, in groups the browser may skip while they are off screen
 * (content-visibility). The browser types; nothing else runs, so this is the browser's own cost.
 */
export function mountGroups(target: HTMLElement, shared: Y.Text): Variant {
	const live = new LiveDocument(shared.toString());
	const editor = document.createElement('div');
	editor.className = 'plain editable';
	editor.contentEditable = 'true';
	editor.setAttribute('role', 'textbox');
	const html: string[] = [];
	let index = 0;
	for (const line of live.tree.all()) {
		if (index % GROUP === 0) html.push(index ? '</div><div class="group">' : '<div class="group">');
		html.push(lineHtml(line));
		index += 1;
	}
	editor.innerHTML = html.join('') + '</div>';
	target.append(editor);
	return {
		caretAt(line) {
			const element = editor.children[Math.floor(line / GROUP)]!.children[line % GROUP] as HTMLElement;
			element.scrollIntoView({ block: 'center' });
			endOf(element);
		},
		text: () => [...editor.querySelectorAll('.line')].map((line) => line.textContent).join('\n')
	};
}
