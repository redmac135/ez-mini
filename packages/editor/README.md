# @ez/editor

Shared Markdown editing surface for ez-blank and ez-journey.

```svelte
<script lang="ts">
	import { Editor, type EditorState } from '@ez/editor';

	let state: EditorState = { text: '', selectionStart: 0, selectionEnd: 0 };
</script>

<Editor initialState={state} onChange={(next) => (state = next)} />
```

`text` is the Markdown source. The host owns document identity, layout width, persistence, and media storage; the editor owns editing behavior and its internal text surface.

## Long pages and large pastes

The editor keeps the page as a tree of lines (`src/basic/line-tree.ts`) with one element per line, so its work for an edit is proportional to the lines the edit touches, not to the page:

- **Parsing:** a line is drawn from its own text and whether a code fence above it is open (`src/basic/line-model.ts`). An edit re-reads its own lines, plus the lines below for as long as a fence it opened or closed changes them.
- **Drawing:** only the edited lines' elements are replaced; the rest stay as they are.
- **Caret and selection:** each lookup finds its line in the tree (about log(lines) steps) and walks that line's DOM.
- **Native edits** (input methods, drag and drop) are read back from a `MutationObserver`, line by line. Only a change the editor cannot place on one line re-reads the page.
- **Lists:** renumbering after Enter, Backspace or Tab parses only the list around the edit.
- **Counts:** words, characters, paragraphs and lines are kept in the tree, so the page's counts never split its text.
- **Host:** `onChange(state, edit)` passes the span an edit replaced, so the host can apply it to its document without comparing texts.

What still goes over the whole page: drawing it when it opens, JavaScript copying the page's text string once per edit (a native copy), exports, and Vim jumps to a line number. `tests/live-document.test.ts` checks on random edits that the tree always matches a parse of the whole text, and times a 100,000-line paste.
