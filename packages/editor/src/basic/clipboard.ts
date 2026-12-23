import { replaceRange, type SelectionRange, type TextChange } from './text';

/** Puts a selection on the clipboard as plain text and as HTML. */
export function writeSelectionToClipboard(
	clipboardData: DataTransfer | null,
	text: string,
	page: { selectionHtml(start: number, end: number): string },
	selection: SelectionRange
) {
	if (!clipboardData) return;

	const slice = text.slice(selection.start, selection.end);
	clipboardData.setData('text/plain', slice);
	clipboardData.setData('text/html', page.selectionHtml(selection.start, selection.end));
}

export function cutSelection(text: string, selection: SelectionRange): TextChange {
	return replaceRange(text, selection, '');
}

export function pasteText(text: string, selection: SelectionRange, pastedText: string): TextChange {
	return replaceRange(text, selection, pastedText);
}
