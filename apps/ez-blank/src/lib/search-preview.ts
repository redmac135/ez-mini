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
	let normalizedText = '';
	const startOf: number[] = [];
	const endOf: number[] = [];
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
	return { lines: lines.slice(startLine, endLine + 1), startLine, endLine };
}
