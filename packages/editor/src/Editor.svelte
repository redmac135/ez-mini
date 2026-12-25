<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { LiveDocument, diffText, type DocLine, type TextEdit } from './basic/live-document';
	import {
		extractText,
		getTextOffset,
		lineHolding,
		rangeOffsets,
		restoreTextOffset
	} from './basic/selection';
	import { KEYBOARD_MIN, keyboardCover, revealCaret } from './basic/caret-view';
	import { cutSelection, pasteText, writeSelectionToClipboard } from './basic/clipboard';
	import {
		applyDeleteBackward,
		applyDeleteForward,
		applyEnterKey,
		applyTabKey,
		renumberAfterDelete
	} from './basic/commands';
	import { EditorHistory, type EditorState } from './basic/history';
	import { replaceRange, type TextChange } from './basic/text';
	import { shouldApplyExternalState } from './basic/state-sync';
	import { rebaseText } from './basic/rebase';
	import { findLinkQuery, insertPageLink, type LinkSuggestion } from './basic/wiki-links';
	import { createVimState, type VimKey, type VimState } from './basic/vim';
	import {
		clipboardText,
		handleVimInput,
		registerFromClipboard,
		vimStatusLabel
	} from './basic/vim-input';
	import {
		measureRemoteCursors,
		type MeasuredRemoteCursor,
		type RemoteCursor
	} from './basic/remote-cursors';

	type Props = {
		initialState?: EditorState;
		placeholder?: string;
		/**
		 * The text and caret after each change. `edit` is the span this change replaced, in the
		 * text before it, when the editor knows it, so the host can apply it without comparing
		 * whole texts; null for a caret move or when several edits are reported at once.
		 */
		onChange?: (state: EditorState, edit: TextEdit | null) => void;
		/** The page as the editor holds it: its counts, and its parsed blocks for exports. */
		onDocumentChange?: (document: LiveDocument) => void;
		onFocusChange?: (focused: boolean) => void;
		spellcheckEnabled?: boolean;
		readOnly?: boolean;
		/**
		 * Drop undo history when `initialState` brings different text, such as merged edits
		 * from another device. Undo then never reverts text this editor did not type.
		 */
		resetHistoryOnExternalText?: boolean;
		/** Collaborators' selections, drawn over the text with their names on hover. */
		remoteCursors?: RemoteCursor[];
		/** Take the caret when the editor appears. Off when the page changed without the person asking. */
		autofocus?: boolean;
		/**
		 * Turns a picture line's source, such as `photo:<id>`, into a URL to show. Without it,
		 * picture lines show only their Markdown. A null answer shows the picture as missing.
		 */
		resolveImage?: (src: string) => Promise<string | null> | string | null;
		/** Image files pasted or dropped into the editor. The host stores them and calls `insertLines`. */
		onImageFiles?: (files: File[]) => void;
		/** Pages to offer after `[[`, for the text typed since. Without it, `[[` is plain text. */
		linkSuggestions?: (query: string) => LinkSuggestion[];
		/**
		 * Opens a page link's target: Ctrl or Cmd and click, Ctrl or Cmd and Enter, or a click
		 * when read-only.
		 */
		onOpenLink?: (target: string) => void;
		/** Vim keys: the editor opens in normal mode and shows the mode at the bottom. */
		vimMode?: boolean;
		/** A Vim `:` command for the app: `write` for :w, :wq and :x, `quit` for :q. */
		onVimCommand?: (command: 'write' | 'quit') => void;
		/**
		 * Where the app shows Vim's mode, such as beside its sync status. Without it the editor
		 * shows the mode itself. Called with null when Vim is off.
		 */
		onVimStatus?: (label: string | null) => void;
	};

	let {
		initialState = { text: '', selectionStart: 0, selectionEnd: 0 },
		placeholder = 'Start typing...',
		onChange = () => {},
		onDocumentChange = () => {},
		onFocusChange = () => {},
		spellcheckEnabled = true,
		readOnly = false,
		resetHistoryOnExternalText = false,
		remoteCursors = [],
		autofocus = true,
		resolveImage,
		onImageFiles,
		linkSuggestions,
		onOpenLink,
		vimMode = false,
		onVimCommand,
		onVimStatus
	}: Props = $props();

	let text = $state('');
	let selectionStart = $state(0);
	let selectionEnd = $state(0);
	let doc = new LiveDocument('');
	/** The span the text changed by since the host was last told; null when it is not one span. */
	let unreported: TextEdit | null | undefined;
	/** A native edit the editor could not follow line by line: the next draw redraws every line. */
	let redrawAll = false;
	/**
	 * The browser's own changes to the text, read after a native edit. The observer hands them over
	 * by itself when another listener for the same event ran first, as a browser's autofill or an
	 * extension has; they wait in `mutationRecords`, or the edit would be drawn over with the old
	 * text.
	 */
	let mutations: MutationObserver | null = null;
	let mutationRecords: MutationRecord[] = [];
	/** Renumbering a list reads only the lines of that list. */
	const listContext = { regionStart: (offset: number) => doc.regionStart(offset) };
	let editor: HTMLDivElement;
	let container: HTMLDivElement;
	let editorHistory: EditorHistory;
	let mounted = $state(false);
	let layoutVersion = $state(0);
	let measuredCursors = $state<MeasuredRemoteCursor[]>([]);
	/** The page list open after `[[`: where the `[[` is, what matches, and where to draw it. */
	type LinkMenu = {
		start: number;
		items: LinkSuggestion[];
		index: number;
		left: number;
		top: number;
	};
	let linkMenu = $state<LinkMenu | null>(null);
	let vim = $state<VimState>(createVimState('insert'));
	let vimNormal = $derived(vimMode && vim.mode !== 'insert');
	let showVim = $derived(vimMode && !readOnly);
	/** Relative line numbers beside each line while Vim is on. */
	let lineNumbers = $state<{ top: number; height: number; label: string; current: boolean }[]>([]);
	/** Where the `[[` is whose list was closed with Escape, so it stays closed. */
	let dismissedLink: number | null = null;

	type EditType = 'typing' | 'deleting' | 'command';
	let lastEditType: EditType | null = null;
	let lastEditTime = 0;
	const TYPING_WINDOW = 750;
	let isApplyingControlledEdit = false;
	/**
	 * Speech-to-text, IMEs and autocorrect compose text in place until `compositionend`.
	 * Rebuilding that text or moving the selection meanwhile makes them lose track of the
	 * phrase and insert all of it again.
	 */
	let composition: {
		before: EditorState;
		/** Text from elsewhere that arrived meanwhile, and the text it was made on. */
		external: { base: string; state: EditorState } | null;
	} | null = null;
	// Safari reports some of these with `isComposing` unset.
	const COMPOSITION_INPUT_TYPES = [
		'insertCompositionText',
		'insertFromComposition',
		'deleteCompositionText'
	];

	/**
	 * Typing, autocorrect and dictation inside one line are the browser's own edits, which the
	 * editor reads back (see `onInput`). Cancelling them and typing the text itself would break
	 * what a device does with the words it entered: correcting one after a space, revising a
	 * dictated phrase. Edits across lines, and Enter, follow Markdown's rules, so the editor makes
	 * those. `onBeforeInput` tells them apart.
	 *
	 * iOS's keyboard also loses its place (capitals after Enter, the next correction) when a key
	 * is cancelled. There the browser makes the edit first, and the editor puts its own in its
	 * place: this is that edit, waiting for the browser's.
	 */
	let pendingEdit: TextChange | null = null;
	const keepsKeyboardInStep =
		typeof navigator !== 'undefined' &&
		(/iP(hone|ad|od)/.test(navigator.userAgent) ||
			// An iPad says it is a Mac, but no Mac has a touch screen.
			(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

	/** Notes the span an edit replaced, to report with the next change. */
	function noteEdit(edit: TextEdit | null) {
		if (!edit) return;
		unreported = unreported === undefined ? edit : null;
	}

	/** Our own DOM changes are not native edits; the observer forgets them. */
	function forgetMutations() {
		takeMutations();
	}

	function takeMutations() {
		const records = [...mutationRecords, ...(mutations?.takeRecords() ?? [])];
		mutationRecords = [];
		return records;
	}

	/**
	 * Moves the editor to `nextText`. Only the lines the change touches are re-read and redrawn.
	 */
	function commitText(
		nextText: string,
		nextSelectionStart?: number,
		nextSelectionEnd?: number,
		restoreSelection = true
	) {
		// The caret before the edit is where the change almost always begins.
		noteEdit(doc.setText(nextText, Math.min(selectionStart, selectionEnd)));
		text = doc.text;
		onDocumentChange(doc);
		hydrateImages(doc.created);
		forgetMutations();

		const start = Math.max(0, Math.min(nextSelectionStart ?? 0, text.length));
		const end = Math.max(0, Math.min(nextSelectionEnd ?? start, text.length));
		selectionStart = start;
		selectionEnd = end;
		if (restoreSelection) restoreTextOffset(editor, doc, start, end);
	}

	function applyState(state: EditorState, forceRerender = false, restoreSelection = true) {
		if (forceRerender) {
			// Draws the page from scratch: once when the editor opens, or after a native edit it
			// could not follow line by line.
			const previous = doc.text;
			doc = new LiveDocument(state.text);
			doc.mount(editor);
			if (doc.text !== previous) unreported = null;
			text = doc.text;
			redrawAll = false;
			onDocumentChange(doc);
			hydrateImages(doc.created);
			forgetMutations();
			if (restoreSelection) {
				restoreTextOffset(editor, doc, state.selectionStart, state.selectionEnd);
			}
			return;
		}

		commitText(state.text, state.selectionStart, state.selectionEnd);
	}

	function emitState(nextSelectionStart: number, nextSelectionEnd: number) {
		selectionStart = Math.max(0, Math.min(nextSelectionStart, text.length));
		selectionEnd = Math.max(0, Math.min(nextSelectionEnd, text.length));
		// The host holds newer text than the editor; reporting ours would erase it.
		if (composition?.external) return;
		const state = { text, selectionStart, selectionEnd };
		const edit = unreported ?? null;
		unreported = undefined;
		onChange(state, edit);
		updateLinkMenu();
	}

	function updateLinkMenu() {
		const found =
			linkSuggestions && !readOnly && !composition && !vimNormal && selectionStart === selectionEnd
				? findLinkQuery(text, selectionStart)
				: null;
		if (!found) dismissedLink = null;
		const items = found && found.start !== dismissedLink ? linkSuggestions!(found.query) : [];
		if (!found || items.length === 0 || !editor?.contains(document.activeElement)) {
			linkMenu = null;
			return;
		}
		const caret = caretBox();
		linkMenu = {
			start: found.start,
			items,
			index: linkMenu?.start === found.start ? Math.min(linkMenu.index, items.length - 1) : 0,
			left: caret.left,
			top: caret.top
		};
	}

	/** Where the caret is, in the editor's own coordinates. */
	function caretBox() {
		const bounds = container.getBoundingClientRect();
		const selection = window.getSelection();
		const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
		const rect =
			range?.getClientRects()[0] ?? range?.startContainer.parentElement?.getBoundingClientRect();
		if (!rect) return { left: 0, top: 0 };
		return { left: rect.left - bounds.left, top: rect.bottom - bounds.top };
	}

	function chooseLink(item: LinkSuggestion) {
		if (!linkMenu || readOnly) return;
		const start = linkMenu.start;
		linkMenu = null;
		editorHistory.push({ text, selectionStart, selectionEnd });
		const change = insertPageLink(text, start, selectionStart, item);
		applyControlledEdit(change.text, change.caret);
	}

	/** Keys for the page list while it is open. Returns true when the key was used. */
	function handleLinkMenuKey(event: KeyboardEvent) {
		if (!linkMenu) return false;
		const count = linkMenu.items.length;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			const step = event.key === 'ArrowDown' ? 1 : -1;
			linkMenu.index = (linkMenu.index + step + count) % count;
		} else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
			chooseLink(linkMenu.items[linkMenu.index]!);
		} else if (event.key === 'Escape') {
			dismissedLink = linkMenu.start;
			linkMenu = null;
			event.stopPropagation();
		} else {
			return false;
		}
		event.preventDefault();
		return true;
	}

	/** The page link the caret is in, if any. */
	function linkAtCaret() {
		const node = window.getSelection()?.anchorNode;
		const element = node instanceof Element ? node : node?.parentElement;
		return element?.closest<HTMLElement>('.wiki-link') ?? null;
	}

	function openLink(element: HTMLElement | null) {
		const target = element?.dataset.wikiTarget;
		if (!target || !onOpenLink) return false;
		onOpenLink(target);
		return true;
	}

	/** Vim's keys. Returns true when Vim used the key. */
	function handleVim(event: KeyboardEvent) {
		if (!vimMode) return false;
		const input: VimKey = {
			key: event.key,
			ctrlKey: event.ctrlKey,
			metaKey: event.metaKey,
			altKey: event.altKey
		};
		// p and P paste from the computer's clipboard, which can only be read asynchronously.
		if (readsClipboard(input) && navigator.clipboard?.readText) {
			event.preventDefault();
			navigator.clipboard
				.readText()
				.catch(() => null)
				.then((clipboard) => {
					vim = registerFromClipboard(vim, clipboard);
					runVim(input);
				});
			return true;
		}
		const used = runVim(input);
		if (!used) return false;
		event.preventDefault();
		// Escape belongs to Vim here: it must not also close or leave the editor.
		if (event.key === 'Escape') event.stopPropagation();
		return true;
	}

	function readsClipboard(input: VimKey) {
		if (input.ctrlKey || input.metaKey || input.altKey) return false;
		if (input.key !== 'p' && input.key !== 'P') return false;
		if (vim.awaiting || vim.mode === 'insert' || vim.mode === 'command') return false;
		return vim.mode !== 'normal' || /^\d*$/.test(vim.pending);
	}

	function runVim(input: VimKey) {
		const { start, end } = getTextOffset(editor, doc);
		const before = vim.register;
		const result = handleVimInput(vim, input, text, { start, end });
		vim = result.vim;
		if (result.vim.register !== before && result.vim.register.text) {
			// Yanks and deletes go to the computer's clipboard too.
			void navigator.clipboard?.writeText(clipboardText(result.vim.register)).catch(() => {});
		}
		if (!result.consumed) return false;
		lastEditType = null;
		if (result.change) {
			if (result.change.text !== text) {
				editorHistory.push({ text, selectionStart: start, selectionEnd: end });
			}
			applyControlledEdit(result.change.text, result.change.start, result.change.end);
		} else if (result.select) {
			restoreTextOffset(editor, doc, result.select.start, result.select.end);
			emitState(result.select.start, result.select.end);
			followCaret();
		}
		if (result.action === 'undo') editorHistory.undo();
		else if (result.action === 'redo') editorHistory.redo();
		if (result.command) onVimCommand?.(result.command);
		return true;
	}

	/**
	 * Relative line numbers: the caret's line shows its own number, the rest count from it. Only
	 * the lines on screen are measured: the first is found by halving the page, so a long page
	 * costs a few measurements more, not one per line.
	 */
	function measureLineNumbers() {
		if (!showVim || !editor || !container) return [];
		const visual = vim.mode === 'visual' || vim.mode === 'visual-line';
		const caret = visual ? vim.head : selectionStart;
		const current = doc.at(Math.min(caret, text.length)).index;
		const origin = container.getBoundingClientRect();
		const viewBottom = window.innerHeight;
		const rectOf = (index: number) => doc.tree.get(index).element?.getBoundingClientRect() ?? null;
		// The first line that ends below the top of the window.
		let low = 0;
		let high = doc.tree.count - 1;
		while (low < high) {
			const middle = (low + high) >> 1;
			const rect = rectOf(middle);
			if (rect && rect.bottom < 0) low = middle + 1;
			else high = middle;
		}
		const numbers: { top: number; height: number; label: string; current: boolean }[] = [];
		for (let index = low; index < doc.tree.count; index += 1) {
			const line = doc.tree.get(index).element;
			if (!line) continue;
			const rect = line.getBoundingClientRect();
			if (rect.top > viewBottom) break;
			// The number sits beside the line's first row, which a heading makes taller.
			const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight) || rect.height;
			numbers.push({
				top: rect.top - origin.top,
				height: Math.min(rect.height, lineHeight),
				label: String(index === current ? index + 1 : Math.abs(index - current)),
				current: index === current
			});
		}
		return numbers;
	}

	/** A click or drag ends a visual selection Vim was tracking; the browser's selection wins. */
	function onMouseUp() {
		if (vimMode && vim.mode !== 'insert' && vim.mode !== 'normal') {
			vim = { ...vim, mode: 'normal', pending: '', commandLine: '' };
		}
		reportSelection();
	}

	function onClick(event: MouseEvent) {
		const target = event.target;
		const link = target instanceof Element ? target.closest<HTMLElement>('.wiki-link') : null;
		if (!link || !(readOnly || event.ctrlKey || event.metaKey)) return;
		if (openLink(link)) event.preventDefault();
	}

	function reportSelection() {
		if (!editor) return;
		const { start, end } = getTextOffset(editor, doc);
		emitState(start, end);
	}

	function applyExternalState(state: EditorState) {
		if (composition) {
			if (composition.external || state.text !== text) {
				composition.external = { base: composition.external?.base ?? text, state };
			}
			return;
		}
		if (resetHistoryOnExternalText && state.text !== text) editorHistory.clear();
		// Text merged from elsewhere must not move the browser's selection into this editor
		// while someone is typing in another field, such as the page title.
		const focused = editor.contains(document.activeElement);
		commitText(state.text, state.selectionStart, state.selectionEnd, focused);
		// The host already holds this text; it is not an edit of ours to report.
		unreported = undefined;
	}

	/** Lets the last lines scroll above the on-screen keyboard while it is open. */
	function makeRoomForKeyboard() {
		const focused = !readOnly && editor.contains(document.activeElement);
		const cover = focused ? keyboardCover(editor) : 0;
		container.style.setProperty('--editor-keyboard-cover', `${cover}px`);
	}

	function onFocusIn() {
		makeRoomForKeyboard();
		onFocusChange(true);
	}

	function onFocusOut() {
		reportSelection();
		linkMenu = null;
		requestAnimationFrame(() => container && makeRoomForKeyboard());
		onFocusChange(false);
	}

	/**
	 * Scrolls to the caret after an edit or a move made by this editor's person. Just before the
	 * next paint, so the page is laid out once for both, which counts on a long page.
	 */
	let followFrame = 0;
	function followCaret() {
		followFrame ||= requestAnimationFrame(() => {
			followFrame = 0;
			if (editor?.contains(document.activeElement)) revealCaret(editor);
		});
	}

	function onCopy(event: ClipboardEvent) {
		event.preventDefault();
		const { start, end } = getTextOffset(editor, doc);
		writeSelectionToClipboard(event.clipboardData, text, doc, { start, end });
	}

	/**
	 * Updates the model after the browser edited the text itself, leaving that text alone. The
	 * observer says which lines the browser changed, and only those are read again. A change it
	 * cannot place on a line, such as lines merged, split or added, re-reads the whole page.
	 */
	function readNativeEdit(): EditorState {
		const records = takeMutations();
		if (redrawAll || !mutations || !readChangedLines(records)) {
			redrawAll = true;
			const previous = doc.text;
			doc = new LiveDocument(extractText(editor));
			if (!doc.adopt(editor)) doc.mount(editor);
			if (doc.text !== previous) unreported = null;
		}
		text = doc.text;
		const { start, end } = getTextOffset(editor, doc);
		return { text, selectionStart: start, selectionEnd: end };
	}

	/** Reads again the lines the browser changed. False when a change is not inside one line. */
	function readChangedLines(records: MutationRecord[]) {
		// A native edit touches a line or two, so a list is enough.
		const changed: DocLine[] = [];
		for (const record of records) {
			if (record.target === editor) return false;
			const target = record.target instanceof Element ? record.target : record.target.parentElement;
			const element = target?.closest('.line') ?? null;
			const line = doc.lineOf(element);
			if (!line || element?.parentNode !== editor) return false;
			if (!changed.includes(line)) changed.push(line);
		}
		// Bottom to top, so the lines above each one keep their place.
		const ordered = changed
			.map((line) => ({ line, start: doc.startOf(line) }))
			.sort((left, right) => right.start - left.start);
		for (const { line, start } of ordered) {
			const next = line.element?.textContent ?? '';
			if (next.includes('\n')) return false;
			// Only what changed inside the line, so someone else's edit beside it is kept.
			const change = diffText(line.text, next);
			if (!change) continue;
			const edit = { from: start + change.from, to: start + change.to, insert: change.insert };
			doc.apply(edit, { draw: false });
			noteEdit(edit);
		}
		return true;
	}

	/**
	 * Draws the lines a native edit changed where the browser left them unlike our drawing, and
	 * otherwise leaves the text and the selection alone. An edit that could not be followed line
	 * by line redraws the page.
	 */
	function renderNativeEdit(state: EditorState) {
		const focused = editor.contains(document.activeElement);
		if (redrawAll) {
			applyState(state, true, focused);
		} else {
			const redrawn = doc.redrawStale();
			hydrateImages(doc.created);
			forgetMutations();
			if (state.text !== doc.text) {
				commitText(state.text, state.selectionStart, state.selectionEnd, focused);
			} else {
				if (redrawn && focused) {
					restoreTextOffset(editor, doc, state.selectionStart, state.selectionEnd);
				}
				onDocumentChange(doc);
			}
		}
		emitState(state.selectionStart, state.selectionEnd);
		followCaret();
	}

	function beginComposition() {
		if (readOnly || composition) return;
		const { start, end } = getTextOffset(editor, doc);
		composition = { before: { text, selectionStart: start, selectionEnd: end }, external: null };
		lastEditType = null;
	}

	function finishComposition() {
		if (!composition) return;
		const { before, external } = composition;
		composition = null;
		let state = readNativeEdit();

		if (external) {
			const merged = rebaseText(external.base, state.text, external.state.text, before.text);
			if (resetHistoryOnExternalText) editorHistory.clear();
			state = {
				text: merged.text,
				selectionStart: merged.mapOffset(state.selectionStart),
				selectionEnd: merged.mapOffset(state.selectionEnd)
			};
		} else if (state.text !== before.text) {
			// One undo step for the whole composition, not one per revision.
			editorHistory.push(before);
		}

		renderNativeEdit(state);
	}

	function onCut(event: ClipboardEvent) {
		event.preventDefault();
		finishComposition();
		const { start, end } = getTextOffset(editor, doc);
		writeSelectionToClipboard(event.clipboardData, text, doc, { start, end });
		if (readOnly) return;
		editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		const change = cutSelection(text, { start, end });
		applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
	}

	/**
	 * Asks the host for each picture line's URL once; lines re-rendered later ask again. Looks only
	 * in the lines just drawn.
	 */
	function hydrateImages(lines: Iterable<HTMLElement>) {
		if (!editor) return;
		const images: HTMLImageElement[] = [];
		for (const line of lines) {
			if (line.classList.contains('image')) {
				images.push(...line.querySelectorAll<HTMLImageElement>('.image-frame img[data-src]'));
			}
		}
		for (const image of images) {
			if (image.dataset.state) continue;
			const source = image.dataset.src ?? '';
			if (!resolveImage) {
				image.dataset.state = 'missing';
				continue;
			}
			image.dataset.state = 'loading';
			Promise.resolve(resolveImage(source))
				.then((url) => {
					if (url) {
						image.src = url;
						image.dataset.state = 'ready';
					} else {
						image.dataset.state = 'missing';
					}
				})
				.catch(() => (image.dataset.state = 'missing'));
		}
	}

	/**
	 * Puts whole lines, such as a photo's Markdown, at the caret (or where it last was), each on a
	 * line of its own, as one undoable step. Leaves the caret after them.
	 */
	export function insertLines(lines: string[]) {
		if (readOnly || lines.length === 0) return;
		finishComposition();
		const start = Math.min(selectionStart, selectionEnd, text.length);
		const end = Math.min(Math.max(selectionStart, selectionEnd), text.length);
		const before = text.slice(0, start);
		const after = text.slice(end);
		const lead = before.length === 0 || before.endsWith('\n') ? '' : '\n';
		const tail = after.startsWith('\n') ? '' : '\n';
		const inserted = lead + lines.join('\n') + tail;
		editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		const caret = before.length + inserted.length;
		applyControlledEdit(before + inserted + after, caret);
	}

	function imageFilesFrom(data: DataTransfer | null) {
		return Array.from(data?.files ?? []).filter((file) => file.type.startsWith('image/'));
	}

	function onDrop(event: DragEvent) {
		if (readOnly || !onImageFiles) return;
		const files = imageFilesFrom(event.dataTransfer);
		if (files.length === 0) return;
		event.preventDefault();
		reportSelection();
		onImageFiles(files);
	}

	function onPaste(event: ClipboardEvent) {
		event.preventDefault();
		finishComposition();
		if (readOnly) return;
		const images = onImageFiles ? imageFilesFrom(event.clipboardData) : [];
		if (images.length > 0) {
			reportSelection();
			onImageFiles?.(images);
			return;
		}
		const pasted = event.clipboardData?.getData('text/plain') ?? '';
		if (!pasted) return;

		const { start, end } = getTextOffset(editor, doc);
		editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		const change = pasteText(text, { start, end }, pasted);
		applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
	}

	function applyControlledEdit(
		nextText: string,
		selectionStart: number,
		selectionEnd = selectionStart
	) {
		isApplyingControlledEdit = true;
		commitText(nextText, selectionStart, selectionEnd);
		isApplyingControlledEdit = false;
		emitState(selectionStart, selectionEnd);
		followCaret();
	}

	/** Makes an edit in place of the browser's own for this event. */
	function makeEdit(event: InputEvent, change: TextChange) {
		if (!keepsKeyboardInStep || !event.isTrusted) {
			event.preventDefault();
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
			return;
		}
		pendingEdit = change;
		// The browser may find nothing to edit, and then sends no input event.
		setTimeout(finishPendingEdit);
	}

	function finishPendingEdit() {
		if (!pendingEdit) return;
		const change = pendingEdit;
		pendingEdit = null;
		if (!editor) return;
		doc.discardNativeEdit(takeMutations());
		hydrateImages(doc.created);
		applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
	}

	/** What an event replaces: the selection, or the words a correction or dictation is about. */
	function editedRange(event: InputEvent): AbstractRange | null {
		const target = event.getTargetRanges?.()[0];
		if (target && editor.contains(target.startContainer) && editor.contains(target.endContainer)) {
			return target;
		}
		const selection = window.getSelection();
		return selection?.rangeCount ? selection.getRangeAt(0) : null;
	}

	function onBeforeInput(event: InputEvent) {
		// Outside insert mode, Vim's keys never type.
		if (readOnly || vimNormal) {
			event.preventDefault();
			return;
		}
		finishPendingEdit();
		if (event.isComposing || COMPOSITION_INPUT_TYPES.includes(event.inputType)) {
			beginComposition();
			return;
		}
		finishComposition();
		const { inputType } = event;
		// A phone's own undo, or the browser's menu: the browser knows only its part of the edits.
		if (inputType === 'historyUndo' || inputType === 'historyRedo') {
			event.preventDefault();
			if (inputType === 'historyUndo') editorHistory.undo();
			else editorHistory.redo();
			return;
		}
		const now = Date.now();
		const inserted =
			inputType === 'insertText' || inputType === 'insertReplacementText'
				? (event.data ?? event.dataTransfer?.getData('text/plain') ?? '')
				: '';
		const isTyping = inputType === 'insertText' && !inserted.includes('\n');
		const isDeleting =
			inputType === 'deleteContentBackward' || inputType === 'deleteContentForward';
		const currentEditType: EditType = isTyping ? 'typing' : isDeleting ? 'deleting' : 'command';

		const { start, end } = getTextOffset(editor, doc);
		const hasSelection = start !== end;
		const shouldPush =
			currentEditType === 'command' ||
			lastEditType !== currentEditType ||
			now - lastEditTime > TYPING_WINDOW ||
			(isDeleting && hasSelection);

		if (shouldPush) {
			editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		}

		lastEditType = currentEditType;
		lastEditTime = now;

		const range = editedRange(event);
		// An event from a script has no edit of the browser's behind it.
		const line = range && event.isTrusted ? lineHolding(doc, range) : null;

		if (inserted) {
			if (line && !inserted.includes('\n')) return;
			const replaced = range ? rangeOffsets(editor, doc, range) : { start, end };
			makeEdit(event, replaceRange(text, replaced, inserted));
			return;
		}

		if (isDeleting) {
			const backward = inputType === 'deleteContentBackward';
			const lineStart = line ? doc.startOf(line) : 0;
			// At the edge of a line it is the line break that goes.
			const atEdge = backward ? start === lineStart : line && end === lineStart + line.text.length;
			if (line && (hasSelection || !atEdge)) return;
			const remove = backward ? applyDeleteBackward : applyDeleteForward;
			makeEdit(event, remove(text, { start, end }, listContext));
			return;
		}

		if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
			makeEdit(event, applyEnterKey(text, { start, end }, listContext));
		}
	}

	// Reconciles at once: a later keystroke or revision must see this edit in the model.
	function onInput(event: Event) {
		if (readOnly || isApplyingControlledEdit) return;
		if (pendingEdit) {
			finishPendingEdit();
			return;
		}

		const { inputType, isComposing } = event as InputEvent;
		const state = readNativeEdit();
		// A drag move deletes, then inserts at a drop point held in the current DOM.
		const dragging = inputType === 'deleteByDrag';
		if (composition || isComposing || dragging) {
			onDocumentChange(doc);
			emitState(state.selectionStart, state.selectionEnd);
			if (!dragging) followCaret();
			// The text may have been dragged out of the editor, with no insert to follow.
			if (dragging) {
				setTimeout(() => {
					if (!composition && editor.isConnected) renderNativeEdit(readNativeEdit());
				});
			}
			return;
		}
		// Deleting in one item can join two lists or part them.
		if (inputType?.startsWith('delete') && state.selectionStart === state.selectionEnd) {
			renderNativeEdit(renumberAfterDelete(state.text, state.selectionStart, listContext));
			return;
		}
		renderNativeEdit(state);
	}

	function onKeydown(event: KeyboardEvent) {
		if (readOnly) return;
		finishPendingEdit();
		// Keys such as Enter to accept a candidate belong to the input method (229).
		if (event.isComposing || event.keyCode === 229) return;
		finishComposition();
		if (handleLinkMenuKey(event)) return;
		if (handleVim(event)) return;
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && openLink(linkAtCaret())) {
			event.preventDefault();
			return;
		}
		const { start, end } = getTextOffset(editor, doc);

		if (event.key === 'Tab' && !(event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			editorHistory.push({ text, selectionStart: start, selectionEnd: end });
			const change = applyTabKey(text, { start, end }, event.shiftKey, listContext);
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
			return;
		}

		// Enter alone reaches `onBeforeInput`, after the device has corrected the word before it.
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || event.altKey)) {
			event.preventDefault();
			editorHistory.push({ text, selectionStart: start, selectionEnd: end });
			const change = applyEnterKey(text, { start, end }, listContext);
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
			return;
		}

		if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'z') {
			event.preventDefault();
			editorHistory.undo();
			return;
		}

		if (
			(event.ctrlKey || event.metaKey) &&
			((event.shiftKey && event.key === 'Z') || event.key === 'y')
		) {
			event.preventDefault();
			editorHistory.redo();
		}
	}

	onMount(() => {
		editorHistory = new EditorHistory(
			() => {
				const { start, end } = getTextOffset(editor, doc);
				return { text, selectionStart: start, selectionEnd: end };
			},
			(state: EditorState) => {
				applyState(state);
				emitState(state.selectionStart, state.selectionEnd);
				followCaret();
			}
		);

		editorHistory.push(initialState);
		// Placing the selection in the text would also give the editor the caret.
		applyState(initialState, true, autofocus);
		// The host gave this text; it is not an edit to report back.
		unreported = undefined;
		mounted = true;
		if (autofocus) editor.focus();

		// The browser's own edits (typing through an input method, a drag) are read from here.
		if (typeof MutationObserver !== 'undefined') {
			mutations = new MutationObserver((records) => mutationRecords.push(...records));
			mutations.observe(editor, { childList: true, characterData: true, subtree: true });
		}

		// Text reflows when the editor resizes or fonts load; cursors follow it.
		const relayout = () => (layoutVersion += 1);
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(relayout);
		observer?.observe(editor);
		void document.fonts?.ready.then(relayout);
		// Line numbers are drawn for the lines on screen, so they follow scrolling.
		let scrollFrame = 0;
		const onScroll = () => {
			if (!showVim || scrollFrame) return;
			scrollFrame = requestAnimationFrame(() => {
				scrollFrame = 0;
				lineNumbers = measureLineNumbers();
			});
		};
		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		// The keyboard opening shortens what shows, over the caret more often than not.
		const viewport = window.visualViewport;
		let tallest = viewport?.height ?? 0;
		let opening = 0;
		const fitKeyboard = () => {
			if (!editor) return;
			makeRoomForKeyboard();
			if (opening && performance.now() - opening < 600) followCaret();
		};
		const onViewportResize = () => {
			const { height } = viewport!;
			// Less than a keyboard is a browser's toolbar, which moves while the person scrolls to
			// read. A keyboard can slide in over several of these events.
			if (tallest - height >= KEYBOARD_MIN) {
				tallest = height;
				opening = performance.now();
			}
			tallest = Math.max(tallest, height);
			// After the app's own listeners, which may resize its screen to what shows.
			requestAnimationFrame(fitKeyboard);
		};
		viewport?.addEventListener('resize', onViewportResize);
		return () => {
			observer?.disconnect();
			mutations?.disconnect();
			document.removeEventListener('scroll', onScroll, { capture: true });
			viewport?.removeEventListener('resize', onViewportResize);
			if (scrollFrame) cancelAnimationFrame(scrollFrame);
		};
	});

	// Turning Vim on starts in normal mode; turning it off leaves plain typing.
	$effect(() => {
		const on = vimMode;
		untrack(() => {
			vim = {
				...createVimState(on ? 'normal' : 'insert'),
				register: vim.register,
				macros: vim.macros,
				lastMacro: vim.lastMacro
			};
		});
	});

	$effect(() => {
		const label = showVim ? vimStatusLabel(vim) : null;
		onVimStatus?.(label);
	});

	$effect(() => () => onVimStatus?.(null));

	$effect(() => {
		void text;
		void selectionStart;
		void vim;
		void layoutVersion;
		void showVim;
		if (!mounted) return;
		untrack(() => {
			lineNumbers = measureLineNumbers();
		});
	});

	$effect(() => {
		const cursors = remoteCursors;
		void text;
		void layoutVersion;
		if (!mounted) return;
		untrack(() => {
			measuredCursors = measureRemoteCursors(editor, container, doc, cursors);
		});
	});

	$effect(() => {
		const nextState = initialState;
		untrack(() => {
			if (mounted && shouldApplyExternalState(nextState, { text, selectionStart, selectionEnd })) {
				applyExternalState(nextState);
			}
		});
	});
</script>

<div class="editor" bind:this={container}>
	<div
		class="editable"
		class:empty={!readOnly && text.length === 0}
		class:vim-normal={vimNormal}
		data-placeholder={placeholder}
		contenteditable={!readOnly}
		spellcheck={!readOnly && spellcheckEnabled}
		bind:this={editor}
		onbeforeinput={onBeforeInput}
		oninput={onInput}
		oncompositionstart={beginComposition}
		oncompositionend={finishComposition}
		onkeydown={onKeydown}
		oncopy={onCopy}
		oncut={onCut}
		onpaste={onPaste}
		ondrop={onDrop}
		onclick={onClick}
		onmouseup={onMouseUp}
		onkeyup={reportSelection}
		onfocusin={onFocusIn}
		onfocusout={onFocusOut}
		aria-label="Markdown editor"
		aria-placeholder={readOnly ? undefined : placeholder}
		aria-readonly={readOnly}
		role="textbox"
		tabindex="0"
	></div>
	{#if showVim && lineNumbers.length > 0}
		<div class="line-numbers" aria-hidden="true">
			{#each lineNumbers as line, index (index)}
				<span
					class:current={line.current}
					style:top="{line.top}px"
					style:height="{line.height}px"
					style:line-height="{line.height}px">{line.label}</span
				>
			{/each}
		</div>
	{/if}
	{#if showVim && !onVimStatus}
		<div class="vim-status" class:vim-insert={vim.mode === 'insert'} aria-live="polite">
			{vimStatusLabel(vim)}
		</div>
	{/if}
	{#if linkMenu}
		<div
			class="link-menu"
			role="listbox"
			aria-label="Link to a page"
			style:left="{linkMenu.left}px"
			style:top="{linkMenu.top}px"
		>
			{#each linkMenu.items as item, index (item.target)}
				<!-- The caret stays in the text: keys pick from here, and a press must not take focus. -->
				<div
					class="link-option"
					role="option"
					tabindex="-1"
					aria-selected={index === linkMenu.index}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => chooseLink(item)}
					onkeydown={() => {}}
				>
					<span class="link-title">{item.title}</span>
					{#if item.hint}<span class="link-hint">{item.hint}</span>{/if}
				</div>
			{/each}
		</div>
	{/if}
	{#if measuredCursors.length > 0}
		<div class="remote-cursors" aria-hidden="true">
			{#each measuredCursors as cursor (cursor.id)}
				{#each cursor.selection as box, index (index)}
					<div
						class="remote-selection"
						style:left="{box.left}px"
						style:top="{box.top}px"
						style:width="{box.width}px"
						style:height="{box.height}px"
						style:--remote-color={cursor.color}
					></div>
				{/each}
				<div
					class="remote-caret"
					data-remote-cursor={cursor.name}
					style:left="{cursor.caret.left}px"
					style:top="{cursor.caret.top}px"
					style:height="{cursor.caret.height}px"
					style:--remote-color={cursor.color}
				>
					<span class="remote-caret-label">{cursor.name}</span>
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.editor {
		--editor-caret-color: var(--color-muted);
		--editor-selection-color: var(--color-selection);
		--editor-placeholder-color: var(--color-subtle);
		--editor-code-background: var(--color-code);
		--editor-muted-color: var(--color-subtle);
		--editor-font-size: 18px;
		--editor-line-height: 1.7;

		position: relative;
		width: 100%;
		padding-bottom: var(--editor-keyboard-cover, 0);
		font-family: var(--font-family-mono);
		font-size: var(--editor-font-size);
		line-height: var(--editor-line-height);
		box-sizing: border-box;
	}

	.editable {
		width: 100%;
		box-sizing: border-box;
		padding: var(--space-8) var(--space-5);
		outline: none;
		white-space: pre-wrap;
		word-break: break-word;
		caret-color: var(--editor-caret-color);
	}

	.remote-cursors {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}

	.remote-selection {
		position: absolute;
		background: var(--remote-color);
		opacity: 0.18;
	}

	.remote-caret {
		position: absolute;
		width: 2px;
		margin-left: -1px;
		background: var(--remote-color);
		/* Only the caret takes the pointer, so its name shows on hover. */
		pointer-events: auto;
	}

	/* A wider hover target than the 2px line, plus a small flag on top. */
	.remote-caret::before {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		left: -4px;
		right: -4px;
	}

	.remote-caret::after {
		content: '';
		position: absolute;
		top: -3px;
		left: -2px;
		width: 6px;
		height: 6px;
		border-radius: 1px;
		background: var(--remote-color);
	}

	.remote-caret-label {
		position: absolute;
		bottom: 100%;
		left: -1px;
		margin-bottom: 3px;
		padding: 1px 6px;
		border-radius: var(--radius-1);
		background: var(--remote-color);
		color: #fff;
		font-size: 12px;
		line-height: 1.5;
		white-space: nowrap;
		opacity: 0;
		visibility: hidden;
		transition:
			opacity 120ms ease,
			visibility 120ms;
	}

	.remote-caret:hover .remote-caret-label {
		opacity: 1;
		visibility: visible;
	}

	.editable::selection {
		background: var(--editor-selection-color);
	}

	.editable.empty::before {
		content: attr(data-placeholder);
		color: var(--editor-placeholder-color);
		pointer-events: none;
		position: absolute;
	}

	:global(.editable .line) {
		display: block;
		min-height: 1.7em;
		margin: 0;
		padding: 0;
	}

	:global(.editable .line.list) {
		padding-left: calc(var(--prefix-width) * 1ch + var(--list-level) * 4ch);
		text-indent: calc(-1 * (var(--prefix-width) * 1ch + var(--list-level) * 4ch));
	}

	:global(.editable .line.image) {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		margin: var(--space-2) 0;
	}

	:global(.editable .image-frame) {
		display: block;
		user-select: none;
	}

	:global(.editable .image-frame img) {
		display: block;
		max-width: 100%;
		max-height: 70vh;
		border-radius: var(--radius-1);
		background: var(--color-code);
	}

	:global(.editable .image-frame img:not([src])) {
		width: 100%;
		aspect-ratio: 4 / 3;
	}

	:global(.editable .image-source) {
		font-size: 0.78em;
		color: var(--editor-muted-color);
	}

	:global(.editable .line.heading) {
		font-weight: var(--font-weight-bold);
	}

	:global(.editable .line.code) {
		background: var(--editor-code-background);
		font-family: var(--font-family-mono);
	}

	:global(.editable .line.code.code_fence) {
		color: var(--editor-muted-color);
	}

	:global(.editable .line.code.code_content) {
		padding-left: 0;
	}

	:global(.editable .inline-code) {
		background: var(--editor-code-background);
		font-family: var(--font-family-mono);
		border-radius: var(--radius-1);
		padding: 0 var(--space-1);
	}

	:global(.editable .inline-code .code-marker) {
		font-weight: inherit;
		font-style: inherit;
	}

	:global(.editable .wiki-link .wiki-label) {
		color: var(--color-fg);
		text-decoration: underline;
		text-decoration-color: var(--editor-muted-color);
		text-underline-offset: 0.2em;
	}

	:global(.editable .wiki-link .wiki-target) {
		color: var(--editor-muted-color);
		font-size: 0.72em;
	}

	:global(.editable .wiki-marker) {
		color: var(--editor-muted-color);
	}

	.editable.vim-normal {
		caret-shape: block;
	}

	/* The numbers hang in the margin left of the text, out of the flow, so the text keeps its
	   width and its lines wrap the same with Vim on or off. A number wider than the editor's own
	   padding reaches into the margin around the editor. */
	.line-numbers {
		position: absolute;
		inset: 0 auto 0 0;
		width: calc(var(--space-5) - var(--space-2));
		pointer-events: none;
		user-select: none;
	}

	.line-numbers span {
		position: absolute;
		right: 0;
		color: var(--editor-muted-color);
		font-family: var(--font-family-mono);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.line-numbers .current {
		color: var(--color-fg);
	}

	.vim-status {
		position: fixed;
		z-index: 20;
		left: max(var(--space-3), env(safe-area-inset-left));
		bottom: max(var(--space-3), env(safe-area-inset-bottom));
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-1);
		background: var(--color-panel);
		color: var(--color-muted);
		font-family: var(--font-family-mono);
		font-size: 13px;
		line-height: 1.4;
		white-space: pre;
		pointer-events: none;
	}

	.vim-status.vim-insert {
		color: var(--color-subtle);
	}

	.link-menu {
		position: absolute;
		z-index: 30;
		min-width: 14rem;
		max-width: min(24rem, 90%);
		margin-top: var(--space-1);
		padding: var(--space-1);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-2, 8px);
		background: var(--color-panel);
		box-shadow: 0 8px 24px var(--color-shadow);
		font-family: var(--font-family-sans, inherit);
		font-size: var(--font-size-sm, 14px);
		line-height: 1.4;
	}

	.link-option {
		display: flex;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-1);
		cursor: pointer;
	}

	.link-option[aria-selected='true'] {
		background: var(--color-hover);
	}

	.link-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.link-hint {
		flex: none;
		color: var(--color-subtle);
	}

	:global(.editable .syntax-marker) {
		font-weight: var(--font-weight-normal);
		font-style: normal;
	}
</style>
