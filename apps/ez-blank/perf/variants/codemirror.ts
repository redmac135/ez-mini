import { EditorState, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { yCollab } from 'y-codemirror.next';
import type * as Y from 'yjs';
import type { Variant } from './main';

const heading = Decoration.line({ class: 'heading' });
const code = Decoration.mark({ class: 'inline-code' });
const bold = Decoration.mark({ class: 'heading' });
/** Marks for the lines on screen only, about what Blank draws. */
const marks = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = this.build(view);
		}
		update(update: ViewUpdate) {
			if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view);
		}
		build(view: EditorView) {
			const builder = new RangeSetBuilder<Decoration>();
			for (const { from, to } of view.visibleRanges) {
				for (let at = from; at <= to; ) {
					const line = view.state.doc.lineAt(at);
					if (/^#{1,6}\s/.test(line.text)) builder.add(line.from, line.from, heading);
					for (const match of line.text.matchAll(/`[^`]+`|\*\*[^*]+\*\*/g))
						builder.add(line.from + match.index, line.from + match.index + match[0].length, match[0][0] === '`' ? code : bold);
					at = line.to + 1;
				}
			}
			return builder.finish();
		}
	},
	{ decorations: (plugin) => plugin.decorations }
);

export function mountCodeMirror(target: HTMLElement, shared: Y.Text): Variant {
	const view = new EditorView({
		parent: target,
		state: EditorState.create({
			doc: shared.toString(),
			extensions: [EditorView.lineWrapping, keymap.of(defaultKeymap), marks, yCollab(shared, null)]
		})
	});
	return {
		caretAt(line) {
			const { to } = view.state.doc.line(line + 1);
			view.focus();
			view.dispatch({ selection: { anchor: to }, effects: EditorView.scrollIntoView(to, { y: 'center' }) });
		},
		text: () => view.state.doc.toString()
	};
}
