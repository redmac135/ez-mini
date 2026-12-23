export const UNTITLED_PAGE = 'Untitled';
export const MAX_TITLE_LENGTH = 48;

/**
 * The title a page shows: its first meaningful line, without Markdown marks. Reads line by line
 * from the top and stops at that line, so a long page is not split up to find it.
 */
export function derivePageTitle(content: string): string {
	let inFence = false;
	for (const rawLine of linesOf(content)) {
		let line = rawLine.trim();
		if (/^(`{3,}|~{3,})(?:\s*\S.*)?$/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (!inFence) {
			if (/^#{1,6}(?:\s+|$)/.test(line)) {
				line = line.replace(/^#{1,6}(?:\s+|$)/, '').replace(/\s+#+\s*$/, '');
			}
			line = line.replace(/(`+)(.+?)\1/g, '$2');
			for (let i = 0; i < 3; i += 1) {
				line = line.replace(
					/(^|[^\p{L}\p{N}_*])(\*{1,3}|_{1,3})(?=\S)(.+?\S|\S)\2(?![\p{L}\p{N}_*])/gu,
					'$1$3'
				);
			}
		}
		line = line.trim().replace(/\s+/g, ' ');
		if (line) return line.slice(0, MAX_TITLE_LENGTH);
	}
	return UNTITLED_PAGE;
}

function* linesOf(content: string) {
	const lineBreak = /\r\n?|\n/g;
	let start = 0;
	for (let found = lineBreak.exec(content); found; found = lineBreak.exec(content)) {
		yield content.slice(start, found.index);
		start = lineBreak.lastIndex;
	}
	yield content.slice(start);
}
