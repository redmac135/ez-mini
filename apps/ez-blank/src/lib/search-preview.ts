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
	const normalizedText = text.toLocaleLowerCase();
	const needle = normalizedQuery.toLocaleLowerCase();
	let cursor = 0;
	let matchIndex = normalizedText.indexOf(needle, cursor);

	while (matchIndex !== -1) {
		if (matchIndex > cursor) parts.push({ text: text.slice(cursor, matchIndex), matched: false });
		const matchEnd = matchIndex + needle.length;
		parts.push({ text: text.slice(matchIndex, matchEnd), matched: true });
		cursor = matchEnd;
		matchIndex = normalizedText.indexOf(needle, cursor);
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
