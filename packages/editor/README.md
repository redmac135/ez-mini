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

## Two views

`EditorViews` holds an `Editor` and shows either it (`view="source"`) or its text with the marks hidden (`view="rendered"`), keeping the line at the top of the window in place. `Rendered` is the reading view on its own; journey's minimized entries use it. Both views tell lines apart with the same rules (`classifyLine`). Web links, struck text, tables and dividers are drawn only when rendered. An empty line is a row tall in both views, so the space between blocks is the space that was typed.

## Long pages and large pastes

The editor keeps the page as a tree of lines (`src/basic/line-tree.ts`) with one element per line, so its work for an edit is proportional to the lines the edit touches, not to the page:

- **Parsing:** a line is drawn from its own text and whether a code fence above it is open (`src/basic/line-model.ts`). An edit re-reads its own lines, plus the lines below for as long as a fence it opened or closed changes them.
- **Drawing:** only the edited lines are drawn, and a line the browser typed in only when its drawing differs; the rest stay as they are.
- **Caret and selection:** each lookup finds its line in the tree (about log(lines) steps) and walks that line's DOM.
- **Native edits** (typing, corrections, dictation, input methods, drag and drop) are read back from a `MutationObserver`, line by line. Only a change the editor cannot place on one line re-reads the page.
- **Lists:** renumbering after Enter, Backspace or Tab parses only the list around the edit.
- **Counts:** words, characters, paragraphs and lines are kept in the tree, so the page's counts never split its text.
- **Host:** `onChange(state, edit)` passes the span an edit replaced, so the host can apply it to its document without comparing texts.

What still goes over the whole page: drawing it when it opens, JavaScript copying the page's text string once per edit (a native copy), exports, and Vim jumps to a line number. `tests/live-document.test.ts` checks on random edits that the tree always matches a parse of the whole text, and times a 100,000-line paste.

## Typing, autocorrect and dictation

Inside one line, the browser makes the edit and the editor reads it back. Don't cancel those events or redraw the line's text for them: devices find the word to correct, and the phrase to revise, by the text they entered. iOS sends dictation as plain `insertText` events, with no composition around them.

Edits that make, join or span lines follow Markdown's rules, so the editor cancels the browser's and makes its own. A browser scrolls to the caret only after its own edits, so after these the editor calls `scrollIntoView` at the caret. An app keeps the caret clear of a bar over its text with `scroll-padding`.

## Quotes

A line that starts with `> ` is a quote. Its marks stay in the text, in grey, and a long line wraps under its own words. Enter starts the next line with the same marks, and on a quote line with nothing after them it takes them away. `>>` or `> >` quotes inside a quote. Lists, headings and code fences inside a quote are drawn as plain text.

## Tables

A table is the lines around the caret that start with a pipe, as plain Markdown (`src/basic/tables.ts`). Tab, Shift+Tab and Enter move between its cells and write it again with every column as wide as its widest cell; typing in a cell never does. Lines that don't start with a pipe cost one check, and only on those keys.

- **Enter** after a first row such as `| a | b |` adds the dashes and an empty row. In a table it goes down a row, adds one after the last, and on an empty last row leaves the table.
- **Tab** goes to the next cell. After the last heading it adds a column, and after the last cell a row. A last column left empty goes away again.
- Going to a cell selects what it holds, so typing replaces it. Colons in the dashes set a column's alignment and are kept.
