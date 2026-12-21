<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { buildDocument, type EditorDocument } from './basic/parser';
	import { reindexLineElements, syncEditorDom } from './basic/dom';
	import { extractText, getTextOffset, restoreTextOffset } from './basic/selection';
	import { cutSelection, pasteText, writeSelectionToClipboard } from './basic/clipboard';
	import {
		applyDeleteBackward,
		applyDeleteForward,
		applyEnterKey,
		applyTabKey
	} from './basic/commands';
	import { EditorHistory, type EditorState } from './basic/history';
	import { replaceRange } from './basic/text';
	import { shouldApplyExternalState } from './basic/state-sync';
	import { rebaseText } from './basic/rebase';
	import {
		measureRemoteCursors,
		type MeasuredRemoteCursor,
		type RemoteCursor
	} from './basic/remote-cursors';

	type Props = {
		initialState?: EditorState;
		placeholder?: string;
		onChange?: (state: EditorState) => void;
		onDocumentChange?: (document: EditorDocument) => void;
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
		onImageFiles
	}: Props = $props();

	let text = $state('');
	let selectionStart = $state(0);
	let selectionEnd = $state(0);
	let documentModel: EditorDocument = buildDocument('');
	let editor: HTMLDivElement;
	let container: HTMLDivElement;
	let editorHistory: EditorHistory;
	let mounted = $state(false);
	let layoutVersion = $state(0);
	let measuredCursors = $state<MeasuredRemoteCursor[]>([]);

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

	function commitText(
		nextText: string,
		nextSelectionStart?: number,
		nextSelectionEnd?: number,
		restoreSelection = true
	) {
		const previousDocument = documentModel;
		const nextDocument = buildDocument(nextText);

		text = nextDocument.text;
		documentModel = nextDocument;
		onDocumentChange(nextDocument);
		syncEditorDom(editor, previousDocument, nextDocument);
		hydrateImages();

		const start = Math.max(0, Math.min(nextSelectionStart ?? 0, nextDocument.text.length));
		const end = Math.max(0, Math.min(nextSelectionEnd ?? start, nextDocument.text.length));
		selectionStart = start;
		selectionEnd = end;
		if (restoreSelection) restoreTextOffset(editor, documentModel, start, end);
	}

	function applyState(state: EditorState, forceRerender = false, restoreSelection = true) {
		if (forceRerender) {
			const nextDocument = buildDocument(state.text);
			text = nextDocument.text;
			documentModel = nextDocument;
			onDocumentChange(nextDocument);
			syncEditorDom(editor, null, nextDocument);
			hydrateImages();
			if (restoreSelection) {
				restoreTextOffset(editor, documentModel, state.selectionStart, state.selectionEnd);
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
		onChange(state);
	}

	function reportSelection() {
		if (!editor) return;
		const { start, end } = getTextOffset(editor, documentModel);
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
	}

	function onFocusIn() {
		onFocusChange(true);
	}

	function onFocusOut() {
		reportSelection();
		onFocusChange(false);
	}

	function onCopy(event: ClipboardEvent) {
		event.preventDefault();
		const { start, end } = getTextOffset(editor, documentModel);
		writeSelectionToClipboard(event.clipboardData, text, documentModel, { start, end });
	}

	/** Updates the model after the browser edited the text itself, leaving that text alone. */
	function readNativeEdit(): EditorState {
		reindexLineElements(editor);
		documentModel = buildDocument(extractText(editor));
		text = documentModel.text;
		const { start, end } = getTextOffset(editor, documentModel);
		return { text, selectionStart: start, selectionEnd: end };
	}

	/**
	 * Redraws the whole document. A native edit can leave the DOM unlike the previous model
	 * (merged or cloned lines), so it cannot be patched line by line.
	 */
	function renderNativeEdit(state: EditorState) {
		applyState(state, true, editor.contains(document.activeElement));
		emitState(state.selectionStart, state.selectionEnd);
	}

	function beginComposition() {
		if (readOnly || composition) return;
		const { start, end } = getTextOffset(editor, documentModel);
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
		const { start, end } = getTextOffset(editor, documentModel);
		writeSelectionToClipboard(event.clipboardData, text, documentModel, { start, end });
		if (readOnly) return;
		editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		const change = cutSelection(text, { start, end });
		commitText(change.text, change.selectionStart, change.selectionEnd);
		emitState(change.selectionStart, change.selectionEnd);
	}

	/** Asks the host for each picture line's URL once; lines re-rendered later ask again. */
	function hydrateImages() {
		if (!editor) return;
		for (const image of editor.querySelectorAll<HTMLImageElement>('.image-frame img[data-src]')) {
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

		const { start, end } = getTextOffset(editor, documentModel);
		editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		const change = pasteText(text, { start, end }, pasted);
		commitText(change.text, change.selectionStart, change.selectionEnd);
		emitState(change.selectionStart, change.selectionEnd);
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
	}

	function onBeforeInput(event: InputEvent) {
		if (readOnly) {
			event.preventDefault();
			return;
		}
		if (event.isComposing || COMPOSITION_INPUT_TYPES.includes(event.inputType)) {
			beginComposition();
			return;
		}
		finishComposition();
		const now = Date.now();
		const isTyping = event.inputType === 'insertText' && !event.data?.includes('\n');
		const isDeleting =
			event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward';
		const currentEditType: EditType = isTyping ? 'typing' : isDeleting ? 'deleting' : 'command';

		const { start, end } = getTextOffset(editor, documentModel);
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

		if (event.inputType === 'insertText' && event.data) {
			event.preventDefault();
			const change = replaceRange(text, { start, end }, event.data);
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
			return;
		}

		if (event.inputType === 'deleteContentBackward') {
			event.preventDefault();
			const change = applyDeleteBackward(text, { start, end });
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
			return;
		}

		if (event.inputType === 'deleteContentForward') {
			event.preventDefault();
			const change = applyDeleteForward(text, { start, end });
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
			return;
		}

		// Virtual keyboards and dictation can break a line without pressing Enter.
		if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
			event.preventDefault();
			const change = applyEnterKey(text, { start, end });
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
		}
	}

	// Reconciles at once: a later keystroke or revision must see this edit in the model.
	function onInput(event: Event) {
		if (readOnly || isApplyingControlledEdit) return;

		const { inputType, isComposing } = event as InputEvent;
		const state = readNativeEdit();
		// A drag move deletes, then inserts at a drop point held in the current DOM.
		const dragging = inputType === 'deleteByDrag';
		if (composition || isComposing || dragging) {
			onDocumentChange(documentModel);
			emitState(state.selectionStart, state.selectionEnd);
			// The text may have been dragged out of the editor, with no insert to follow.
			if (dragging) {
				setTimeout(() => {
					if (!composition && editor.isConnected) renderNativeEdit(readNativeEdit());
				});
			}
			return;
		}
		renderNativeEdit(state);
	}

	function onKeydown(event: KeyboardEvent) {
		if (readOnly) return;
		// Keys such as Enter to accept a candidate belong to the input method (229).
		if (event.isComposing || event.keyCode === 229) return;
		finishComposition();
		const { start, end } = getTextOffset(editor, documentModel);

		if (event.key === 'Tab' && !(event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			editorHistory.push({ text, selectionStart: start, selectionEnd: end });
			const change = applyTabKey(text, { start, end }, event.shiftKey);
			commitText(change.text, change.selectionStart, change.selectionEnd);
			emitState(change.selectionStart, change.selectionEnd);
			return;
		}

		if (event.key === 'Enter') {
			event.preventDefault();
			editorHistory.push({ text, selectionStart: start, selectionEnd: end });
			const change = applyEnterKey(text, { start, end });
			commitText(change.text, change.selectionStart, change.selectionEnd);
			emitState(change.selectionStart, change.selectionEnd);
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
				const { start, end } = getTextOffset(editor, documentModel);
				return { text, selectionStart: start, selectionEnd: end };
			},
			(state: EditorState) => {
				applyState(state);
				emitState(state.selectionStart, state.selectionEnd);
			}
		);

		editorHistory.push(initialState);
		// Placing the selection in the text would also give the editor the caret.
		applyState(initialState, true, autofocus);
		mounted = true;
		if (autofocus) editor.focus();

		// Text reflows when the editor resizes or fonts load; cursors follow it.
		const relayout = () => (layoutVersion += 1);
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(relayout);
		observer?.observe(editor);
		void document.fonts?.ready.then(relayout);
		return () => observer?.disconnect();
	});

	$effect(() => {
		const cursors = remoteCursors;
		void text;
		void layoutVersion;
		if (!mounted) return;
		untrack(() => {
			measuredCursors = measureRemoteCursors(editor, container, documentModel, cursors);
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
		onmouseup={reportSelection}
		onkeyup={reportSelection}
		onfocusin={onFocusIn}
		onfocusout={onFocusOut}
		aria-label="Markdown editor"
		aria-placeholder={readOnly ? undefined : placeholder}
		aria-readonly={readOnly}
		role="textbox"
		tabindex="0"
	></div>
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

	:global(.editable .syntax-marker) {
		font-weight: var(--font-weight-normal);
		font-style: normal;
	}
</style>
