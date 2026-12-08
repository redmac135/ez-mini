<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { buildDocument, type EditorDocument } from './basic/parser';
	import { syncEditorDom } from './basic/dom';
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
	};

	let {
		initialState = { text: '', selectionStart: 0, selectionEnd: 0 },
		placeholder = 'Start typing...',
		onChange = () => {},
		onDocumentChange = () => {},
		onFocusChange = () => {},
		spellcheckEnabled = true,
		readOnly = false,
		resetHistoryOnExternalText = false
	}: Props = $props();

	let text = $state('');
	let selectionStart = $state(0);
	let selectionEnd = $state(0);
	let documentModel: EditorDocument = buildDocument('');
	let editor: HTMLDivElement;
	let editorHistory: EditorHistory;
	let mounted = $state(false);

	type EditType = 'typing' | 'deleting' | 'command';
	let lastEditType: EditType | null = null;
	let lastEditTime = 0;
	const TYPING_WINDOW = 750;
	let isApplyingControlledEdit = false;

	function commitText(nextText: string, nextSelectionStart?: number, nextSelectionEnd?: number) {
		const previousDocument = documentModel;
		const nextDocument = buildDocument(nextText);

		text = nextDocument.text;
		documentModel = nextDocument;
		onDocumentChange(nextDocument);
		syncEditorDom(editor, previousDocument, nextDocument);

		const start = Math.max(0, Math.min(nextSelectionStart ?? 0, nextDocument.text.length));
		const end = Math.max(0, Math.min(nextSelectionEnd ?? start, nextDocument.text.length));
		selectionStart = start;
		selectionEnd = end;
		restoreTextOffset(editor, documentModel, start, end);
	}

	function applyState(state: EditorState, forceRerender = false) {
		if (forceRerender) {
			const nextDocument = buildDocument(state.text);
			text = nextDocument.text;
			documentModel = nextDocument;
			onDocumentChange(nextDocument);
			syncEditorDom(editor, null, nextDocument);
			restoreTextOffset(editor, documentModel, state.selectionStart, state.selectionEnd);
			return;
		}

		commitText(state.text, state.selectionStart, state.selectionEnd);
	}

	function emitState(nextSelectionStart: number, nextSelectionEnd: number) {
		selectionStart = Math.max(0, Math.min(nextSelectionStart, text.length));
		selectionEnd = Math.max(0, Math.min(nextSelectionEnd, text.length));
		const state = { text, selectionStart, selectionEnd };
		onChange(state);
	}

	function reportSelection() {
		if (!editor) return;
		const { start, end } = getTextOffset(editor, documentModel);
		emitState(start, end);
	}

	function applyExternalState(state: EditorState) {
		if (resetHistoryOnExternalText && state.text !== text) editorHistory.clear();
		applyState(state);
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

	function onCut(event: ClipboardEvent) {
		event.preventDefault();
		const { start, end } = getTextOffset(editor, documentModel);
		writeSelectionToClipboard(event.clipboardData, text, documentModel, { start, end });
		if (readOnly) return;
		editorHistory.push({ text, selectionStart: start, selectionEnd: end });
		const change = cutSelection(text, { start, end });
		commitText(change.text, change.selectionStart, change.selectionEnd);
		emitState(change.selectionStart, change.selectionEnd);
	}

	function onPaste(event: ClipboardEvent) {
		event.preventDefault();
		if (readOnly) return;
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

		if (event.isComposing) return;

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

		if (event.inputType === 'insertParagraph') {
			event.preventDefault();
			const change = replaceRange(text, { start, end }, '\n');
			applyControlledEdit(change.text, change.selectionStart, change.selectionEnd);
		}
	}

	function onInput() {
		if (readOnly || isApplyingControlledEdit) return;

		requestAnimationFrame(() => {
			if (readOnly || !editor?.isConnected) return;
			const { start, end } = getTextOffset(editor, documentModel);
			commitText(extractText(editor), start, end);
			emitState(start, end);
		});
	}

	function onKeydown(event: KeyboardEvent) {
		if (readOnly) return;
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
		applyState(initialState, true);
		mounted = true;
		editor.focus();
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

<div class="editor">
	<div
		class="editable"
		class:empty={!readOnly && text.length === 0}
		data-placeholder={placeholder}
		contenteditable={!readOnly}
		spellcheck={!readOnly && spellcheckEnabled}
		bind:this={editor}
		onbeforeinput={onBeforeInput}
		oninput={onInput}
		onkeydown={onKeydown}
		oncopy={onCopy}
		oncut={onCut}
		onpaste={onPaste}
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
