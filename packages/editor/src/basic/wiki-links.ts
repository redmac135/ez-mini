/**
 * Links between pages: `[[username/page-id|Title]]`. The page id is the stable part; the
 * username says whose page it is, and the label is what the link reads as. A link is written
 * with the first 8 characters of the page's id, which is enough to find it among the pages on
 * this device. It opens nothing by itself, so it need not be hard to guess.
 */

export interface LinkSuggestion {
	/** What goes before the `|`, such as `ann/0b6a3c1e`. */
	target: string;
	title: string;
	/** A short note shown beside the title, such as who shared the page. */
	hint?: string;
}

const PAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;
const SHORT_ID_LENGTH = 8;
const MAX_QUERY_LENGTH = 80;

/**
 * The link being typed at the caret: the `[[` before it on the same line, with no bracket or
 * `|` typed since. Returns where the `[[` starts and what follows it.
 */
export function findLinkQuery(text: string, caret: number) {
	const before = text.slice(0, caret);
	const line = before.slice(before.lastIndexOf('\n') + 1);
	const open = line.lastIndexOf('[[');
	if (open === -1) return null;
	const query = line.slice(open + 2);
	if (/[[\]|]/.test(query) || query.length > MAX_QUERY_LENGTH) return null;
	return { start: caret - line.length + open, query };
}

/** A label that cannot end the link early. */
export function linkLabel(title: string) {
	return (
		title
			.replace(/[[\]|\n]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim() || 'Untitled'
	);
}

/** Replaces `[[query` (from `start` to `end`) with a whole link, caret after it. */
export function insertPageLink(
	text: string,
	start: number,
	end: number,
	suggestion: Pick<LinkSuggestion, 'target' | 'title'>
) {
	// A `]]` typed ahead of time belongs to this link.
	const after = text.slice(end).startsWith(']]') ? end + 2 : end;
	const link = `[[${suggestion.target}|${linkLabel(suggestion.title)}]]`;
	return { text: text.slice(0, start) + link + text.slice(after), caret: start + link.length };
}

/**
 * The target for a page: `username/id`, or the bare id when there is no username. The id is the
 * short one, unless another of `pageIds` starts the same.
 */
export function pageLinkTarget(
	username: string | null | undefined,
	pageId: string,
	pageIds: string[]
) {
	const short = pageId.slice(0, SHORT_ID_LENGTH);
	const id = pageIds.some((other) => other !== pageId && other.startsWith(short)) ? pageId : short;
	return username ? `${username}/${id}` : id;
}

/** The page id a link names, short or whole, or null when the target names no page id. */
export function pageIdFromLinkTarget(target: string) {
	const last = target.trim().split('/').at(-1) ?? '';
	return PAGE_ID.test(last) ? last.toLowerCase() : null;
}

/** The one page a link's id names, or null when no page here has it or more than one does. */
export function findLinkedPage(id: string, pageIds: string[]) {
	const matches = pageIds.filter((pageId) => pageId.startsWith(id));
	return matches.length === 1 ? matches[0]! : null;
}

/** Pages whose title contains the query, best matches first. */
export function matchPages<T extends { title: string }>(pages: T[], query: string, limit = 8) {
	const needle = query.trim().toLocaleLowerCase();
	return pages
		.map((page) => ({ page, at: page.title.toLocaleLowerCase().indexOf(needle) }))
		.filter((entry) => entry.at !== -1)
		.sort((left, right) => (left.at === 0 ? 0 : 1) - (right.at === 0 ? 0 : 1))
		.slice(0, limit)
		.map((entry) => entry.page);
}
