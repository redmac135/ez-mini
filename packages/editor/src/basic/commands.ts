import { getListMetadata, normalizeOrderedListNumbers, type ListContext } from './lists';
import { QUOTE } from './parser';
import { moveInTable } from './tables';
import {
	deleteBackward,
	deleteForward,
	getCurrentLineBounds,
	getSelectedBlockBounds,
	replaceRange,
	type SelectionRange,
	type TextChange
} from './text';

/**
 * Each command takes an optional `ListContext` from the editor's line index, so renumbering a
 * list reads only that list. Without it, lists are found from the start of the page.
 */
export function applyTabKey(
	text: string,
	selection: SelectionRange,
	shiftKey: boolean,
	context?: ListContext
): TextChange {
	const inTable = moveInTable(text, selection, shiftKey ? 'previous' : 'next', context);
	if (inTable) return inTable;

	if (selection.start !== selection.end) {
		return applyTabToSelection(text, selection, shiftKey, context);
	}

	return applyTabToLine(text, selection.start, shiftKey, context);
}

export function applyEnterKey(
	text: string,
	selection: SelectionRange,
	context?: ListContext
): TextChange {
	const inTable = moveInTable(text, selection, 'down', context);
	if (inTable) return inTable;

	const { start, end } = selection;
	const { lineStart, lineEnd } = getCurrentLineBounds(text, start);
	const lineText = text.slice(lineStart, lineEnd);
	const quote = context?.inCode?.(start) ? null : QUOTE.exec(lineText);
	if (quote) return enterInQuote(text, selection, { lineStart, lineEnd }, quote[0]);
	const metadata = getListMetadata(lineText);

	if (metadata.listLevel === 0) {
		return {
			text: text.slice(0, start) + '\n' + text.slice(end),
			selectionStart: start + 1,
			selectionEnd: start + 1
		};
	}

	if (metadata.ordered && lineText.trim().match(/^\d+\.$/)) {
		const nextText = text.slice(0, lineStart) + text.slice(lineEnd);
		return normalizeListEdit(
			nextText,
			getSplitListAffectedRange(nextText, lineStart),
			{
				start: lineStart,
				end: lineStart
			},
			context
		);
	}

	if (!metadata.ordered && lineText.trim() === '-') {
		return {
			text: text.slice(0, lineStart) + text.slice(lineEnd),
			selectionStart: lineStart,
			selectionEnd: lineStart
		};
	}

	const indent = '    '.repeat(metadata.listLevel - 1);
	const prefix = metadata.ordered ? `${indent}${metadata.listNumber + 1}. ` : `${indent}- `;
	const nextSelection = start + 1 + prefix.length;

	return normalizeListEdit(
		text.slice(0, start) + '\n' + prefix + text.slice(end),
		{ start: lineStart, end: nextSelection },
		{ start: nextSelection, end: nextSelection },
		context
	);
}

/**
 * Enter in a quote starts the next line with the same marks. On a quote line with nothing after
 * them it takes them away, which leaves the quote, as Enter does on an empty list item. At the
 * very start of a quote line it opens a plain line above.
 */
function enterInQuote(
	text: string,
	{ start, end }: SelectionRange,
	{ lineStart, lineEnd }: { lineStart: number; lineEnd: number },
	prefix: string
): TextChange {
	const contentStart = lineStart + prefix.length;
	if (end <= lineEnd && text.slice(contentStart, lineEnd).trim() === '') {
		return replaceRange(text, { start: lineStart, end: lineEnd }, '');
	}
	if (start === end && start < contentStart) {
		const change = replaceRange(text, { start: lineStart, end: lineStart }, '\n');
		return { ...change, selectionStart: start + 1, selectionEnd: start + 1 };
	}
	return replaceRange(text, { start, end }, `\n${prefix.trimEnd()} `);
}

export function applyDeleteBackward(
	text: string,
	selection: SelectionRange,
	context?: ListContext
): TextChange {
	const change = deleteBackward(text, selection);
	return normalizeListEdit(
		change.text,
		getDeleteAffectedRange(text, selection, 'backward'),
		{
			start: change.selectionStart,
			end: change.selectionEnd
		},
		context
	);
}

export function applyDeleteForward(
	text: string,
	selection: SelectionRange,
	context?: ListContext
): TextChange {
	const change = deleteForward(text, selection);
	return normalizeListEdit(
		change.text,
		getDeleteAffectedRange(text, selection, 'forward'),
		{
			start: change.selectionStart,
			end: change.selectionEnd
		},
		context
	);
}

function applyTabToSelection(
	text: string,
	selection: SelectionRange,
	shiftKey: boolean,
	context?: ListContext
): TextChange {
	const { blockStart, blockEnd } = getSelectedBlockBounds(text, selection);
	const block = text.slice(blockStart, blockEnd);
	const lines = block.split('\n');

	const modified = lines.map((line) => {
		const metadata = getListMetadata(line);
		if (shiftKey) {
			if (line.startsWith('    ')) return line.slice(4);
			if (metadata.listLevel === 1) return line.replace(/^- /, '').replace(/^\d+\. /, '');
			return line;
		}

		return `    ${line}`;
	});

	const nextBlock = modified.join('\n');
	return normalizeListEdit(
		text.slice(0, blockStart) + nextBlock + text.slice(blockEnd),
		{ start: blockStart, end: blockStart + nextBlock.length },
		{ start: blockStart, end: blockStart + nextBlock.length },
		context
	);
}

function applyTabToLine(
	text: string,
	position: number,
	shiftKey: boolean,
	context?: ListContext
): TextChange {
	const { lineStart, lineEnd } = getCurrentLineBounds(text, position);
	const lineText = text.slice(lineStart, lineEnd);
	const metadata = getListMetadata(lineText);

	if (shiftKey) {
		if (lineText.startsWith('    ')) {
			return normalizeListEdit(
				text.slice(0, lineStart) + lineText.slice(4) + text.slice(lineEnd),
				{ start: lineStart, end: lineEnd - 4 },
				{ start: position - 4, end: position - 4 },
				context
			);
		}

		if (metadata.listLevel === 1) {
			const updatedLine = lineText.replace(/^- /, '').replace(/^\d+\. /, '');
			const nextSelection = Math.max(lineStart, position - metadata.prefix.length);
			return normalizeListEdit(
				text.slice(0, lineStart) + updatedLine + text.slice(lineEnd),
				{ start: lineStart, end: lineStart + updatedLine.length },
				{ start: nextSelection, end: nextSelection },
				context
			);
		}

		return {
			text,
			selectionStart: position,
			selectionEnd: position
		};
	}

	if (metadata.listLevel > 0) {
		return normalizeListEdit(
			text.slice(0, lineStart) + '    ' + text.slice(lineStart),
			{ start: lineStart, end: lineEnd + 4 },
			{ start: position + 4, end: position + 4 },
			context
		);
	}

	return {
		text: text.slice(0, position) + '    ' + text.slice(position),
		selectionStart: position + 4,
		selectionEnd: position + 4
	};
}

function normalizeListEdit(
	text: string,
	affectedRange: SelectionRange,
	selection: SelectionRange,
	context?: ListContext
) {
	return normalizeOrderedListNumbers(text, affectedRange, selection, context);
}

function getDeleteAffectedRange(
	text: string,
	selection: SelectionRange,
	direction: 'backward' | 'forward'
): SelectionRange {
	if (selection.start !== selection.end) {
		return selection;
	}

	if (direction === 'backward') {
		const start = Math.max(0, selection.start - 1);
		return { start, end: selection.start };
	}

	const end = Math.min(text.length, selection.end + 1);
	return { start: selection.start, end };
}

function getSplitListAffectedRange(text: string, boundary: number): SelectionRange {
	return {
		start: Math.max(0, boundary - 1),
		end: Math.min(text.length, boundary + 1)
	};
}
