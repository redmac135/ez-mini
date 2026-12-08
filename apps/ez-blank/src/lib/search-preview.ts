export interface SearchTextPart {
	text: string;
	matched: boolean;
}

export interface SearchPreview {
	lines: string[];
	startLine: number;
	endLine: number;
}

/** Split text into literal, safely-renderable parts around every case-insensitive match. */
export function splitSearchMatch(text: string, query: string): SearchTextPart[] {
	const normalizedQuery = query.trim();
	if (!normalizedQuery) return [{ text, matched: false }];

	const parts: SearchTextPart[] = [];
	const needle = normalizedQuery.toLocaleLowerCase();
	let normalizedText = text.toLocaleLowerCase();
	const startOf: number[] = [];
	const endOf: number[] = [];
	if (normalizedText.length === text.length) {
		for (let i = 0; i < text.length; i++) {
			startOf.push(i);
			endOf.push(i + 1);
		}
	} else {
		normalizedText = '';
		let offset = 0;
		for (const char of text) {
			const lowered = char.toLocaleLowerCase();
			normalizedText += lowered;
			for (let i = 0; i < lowered.length; i++) {
				startOf.push(offset);
				endOf.push(offset + char.length);
			}
			offset += char.length;
		}
	}

	let cursor = 0;
	let searchFrom = 0;
	let matchIndex = normalizedText.indexOf(needle, searchFrom);

	while (matchIndex !== -1) {
		const start = startOf[matchIndex];
		const end = endOf[matchIndex + needle.length - 1];
		if (start > cursor) parts.push({ text: text.slice(cursor, start), matched: false });
		parts.push({ text: text.slice(start, end), matched: true });
		cursor = end;
		searchFrom = matchIndex + needle.length;
		while (searchFrom < normalizedText.length && startOf[searchFrom] < cursor) searchFrom++;
		matchIndex = normalizedText.indexOf(needle, searchFrom);
	}

	if (cursor < text.length || parts.length === 0) {
		parts.push({ text: text.slice(cursor), matched: false });
	}
	return parts;
}

const MATCH_CONTEXT_CHARS = 24;

function clipBeforeFirstMatch(line: string, query: string): string {
	const parts = splitSearchMatch(line, query);
	const firstMatch = parts.findIndex((part) => part.matched);
	const matchStart = parts
		.slice(0, firstMatch)
		.reduce((length, part) => length + part.text.length, 0);
	if (firstMatch === -1 || matchStart <= MATCH_CONTEXT_CHARS) return line;

	const windowStart = matchStart - MATCH_CONTEXT_CHARS;
	const wordBreak = line.indexOf(' ', windowStart);
	let cut = wordBreak !== -1 && wordBreak < matchStart ? wordBreak + 1 : windowStart;
	const code = line.charCodeAt(cut);
	if (code >= 0xdc00 && code <= 0xdfff) cut++;
	return `…${line.slice(cut)}`;
}

/** Return the matching body line and its immediate neighbors, bounded by the document. */
export function getSearchPreview(content: string, query: string): SearchPreview | null {
	const normalizedQuery = query.trim().toLocaleLowerCase();
	if (!normalizedQuery) return null;

	const lines = content.split(/\r?\n/);
	const matchingLine = lines.findIndex((line) =>
		line.toLocaleLowerCase().includes(normalizedQuery)
	);
	if (matchingLine === -1) return null;

	const startLine = Math.max(0, matchingLine - 1);
	const endLine = Math.min(lines.length - 1, matchingLine + 1);
	const previewLines = lines.slice(startLine, endLine + 1);
	previewLines[matchingLine - startLine] = clipBeforeFirstMatch(lines[matchingLine], query);
	return { lines: previewLines, startLine, endLine };
}
