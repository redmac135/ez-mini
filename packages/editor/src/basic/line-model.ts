import type { InlineNode } from './ast.ts';
import { QUOTE, parseInlineText, type EditorLine, type LineKind } from './parser.ts';

/**
 * How one line of the page is drawn depends only on its own text and on whether a code fence
 * above it is still open. So the editor can classify a line on its own, and after an edit it
 * re-reads just the edited lines, plus the lines below them for as long as a fence opened or
 * closed by the edit changes whether they are code. `buildDocument` gives the same lines; the
 * tests compare the two on random documents.
 */
export interface CodeState {
	/** Inside a fenced code block, and the language its opening fence named. */
	inCode: boolean;
	language: string | null;
}

export const OUTSIDE_CODE: CodeState = Object.freeze({ inCode: false, language: null });

export interface LineInfo {
	kind: LineKind;
	prefix: string;
	listLevel: number;
	listNumber: number;
	headingLevel: number;
	codeBlockLanguage: string | null;
	/** Parsed inline text, with ranges measured from the start of the line. */
	inline: InlineNode[];
}

const FENCE = /^```([A-Za-z0-9_-]+)?\s*$/;
const UNORDERED = /^((?: {4})*)- /;
const ORDERED = /^((?: {4})*)(\d+)\. /;
const HEADING = /^(#{1,6})\s+/;

/** The line's drawing information and the code state after it. */
export function classifyLine(
	text: string,
	before: CodeState,
	withInline = true
): { info: LineInfo; after: CodeState } {
	const fence = FENCE.exec(text);
	if (fence) {
		if (before.inCode) {
			// A closing fence ends the block and keeps the opening fence's language.
			return { info: codeLine('code_fence', '```', before.language), after: OUTSIDE_CODE };
		}
		const language = fence[1] ?? null;
		return {
			info: codeLine('code_fence', '```', language),
			after: language === null ? IN_PLAIN_CODE : { inCode: true, language }
		};
	}
	if (before.inCode) return { info: codeLine('code_content', '', before.language), after: before };

	const unordered = UNORDERED.exec(text);
	if (unordered) {
		return {
			info: textLine(
				text,
				'unordered_list_item',
				unordered[0],
				unordered[1]!.length / 4 + 1,
				0,
				withInline
			),
			after: OUTSIDE_CODE
		};
	}
	const ordered = ORDERED.exec(text);
	if (ordered) {
		return {
			info: textLine(
				text,
				'ordered_list_item',
				ordered[0],
				ordered[1]!.length / 4 + 1,
				Number.parseInt(ordered[2]!, 10),
				withInline
			),
			after: OUTSIDE_CODE
		};
	}
	const heading = HEADING.exec(text);
	if (heading) {
		const info = textLine(text, 'heading', heading[0], 0, 0, withInline);
		info.headingLevel = heading[1]!.length;
		return { info, after: OUTSIDE_CODE };
	}
	const quote = QUOTE.exec(text);
	if (quote) {
		return { info: textLine(text, 'quote', quote[0], 0, 0, withInline), after: OUTSIDE_CODE };
	}
	return { info: textLine(text, 'paragraph', '', 0, 0, withInline), after: OUTSIDE_CODE };
}

const IN_PLAIN_CODE: CodeState = Object.freeze({ inCode: true, language: null });

function codeLine(kind: LineKind, prefix: string, language: string | null): LineInfo {
	return {
		kind,
		prefix,
		listLevel: 0,
		listNumber: 0,
		headingLevel: 0,
		codeBlockLanguage: language,
		inline: []
	};
}

function textLine(
	text: string,
	kind: LineKind,
	prefix: string,
	listLevel: number,
	listNumber: number,
	withInline: boolean
): LineInfo {
	return {
		kind,
		prefix,
		listLevel,
		listNumber,
		headingLevel: 0,
		codeBlockLanguage: null,
		inline: withInline ? parseInlineText(text.slice(prefix.length), prefix.length) : []
	};
}

export function sameCodeState(left: CodeState, right: CodeState) {
	return left.inCode === right.inCode && left.language === right.language;
}

/** Whether two lines draw the same, so an unchanged line keeps its element. */
export function sameDrawing(left: LineInfo, right: LineInfo) {
	return (
		left.kind === right.kind &&
		left.prefix === right.prefix &&
		left.listLevel === right.listLevel &&
		left.listNumber === right.listNumber &&
		left.headingLevel === right.headingLevel &&
		left.codeBlockLanguage === right.codeBlockLanguage
	);
}

/** Whether a line can neither continue a list or code block nor hold one: no such block crosses it. */
export function isOutsideLists(kind: LineKind) {
	return kind === 'paragraph' || kind === 'heading' || kind === 'quote';
}

/** An `EditorLine` for drawing one line, which needs no position in the page. */
export function toEditorLine(id: string, text: string, info: LineInfo): EditorLine {
	return {
		id,
		index: 0,
		raw: text,
		range: { start: 0, end: text.length },
		kind: info.kind,
		listLevel: info.listLevel,
		listNumber: info.listNumber,
		headingLevel: info.headingLevel,
		prefix: info.prefix,
		prefixRange: info.prefix.length > 0 ? { start: 0, end: info.prefix.length } : null,
		contentRange: { start: info.prefix.length, end: text.length },
		inline: info.inline,
		codeBlockLanguage: info.codeBlockLanguage
	};
}

/** Words on one line, as the page's word count splits them: runs of non-space characters. */
export function countWords(text: string) {
	const trimmed = text.trim();
	return trimmed ? trimmed.split(/\s+/).length : 0;
}

/** A line holding only white space, which separates paragraphs. */
export function isBlankLine(text: string) {
	return text.trim() === '';
}
