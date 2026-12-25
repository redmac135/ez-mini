import { classifyLine, OUTSIDE_CODE, type CodeState } from './line-model.ts';
import { parseImageLine } from './parser.ts';

/**
 * What the rendered view draws: the page's Markdown as blocks, with its marks taken out. Lines are
 * told apart by the same rules as in the editor (`classifyLine`), so a line is a heading, a list
 * item, a quote or code in both views. Web links, struck text, tables and dividers are read only
 * here; the source view shows them as they were typed. An empty line is a block too, so the space
 * between blocks is the space that was typed.
 *
 * Every block and row carries the number of its source line, so switching views can keep the place.
 */
export type RenderedInline =
	| { type: 'text'; text: string }
	| { type: 'code'; text: string }
	| { type: 'strong'; children: RenderedInline[] }
	| { type: 'emphasis'; children: RenderedInline[] }
	| { type: 'strike'; children: RenderedInline[] }
	| { type: 'link'; href: string; children: RenderedInline[] }
	| { type: 'page_link'; target: string; text: string };

export type RenderedBlock =
	| { type: 'heading'; line: number; level: number; children: RenderedInline[] }
	| { type: 'paragraph'; line: number; rows: { line: number; children: RenderedInline[] }[] }
	| {
			type: 'list';
			line: number;
			rows: { line: number; prefix: string; level: number; children: RenderedInline[] }[];
	  }
	| { type: 'code'; line: number; language: string | null; rows: { line: number; text: string }[] }
	| { type: 'quote'; line: number; blocks: RenderedBlock[] }
	| { type: 'image'; line: number; alt: string; src: string }
	| { type: 'table'; line: number; head: RenderedInline[][]; rows: TableRow[] }
	| { type: 'divider'; line: number }
	| { type: 'blank'; line: number };

type TableRow = { line: number; cells: RenderedInline[][] };

const DIVIDER = /^(?:-{3,}|\*{3,}|_{3,})\s*$/;
/** The row of dashes under a table's first row. */
const TABLE_RULE = /^(?=.*\|)\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** One cell, to the pipe that ends it or the end of the row: a pipe that is escaped, in `code` or in a [[page|link]] doesn't end it. */
const TABLE_CELL = /((?:\\.|`[^`]*`|\[\[[^[\]]*\]\]|[^|])*)(?:\||$)/g;

/** The page as blocks. `firstLine` is the number of the text's first line in the page. */
export function parseRendered(text: string, firstLine = 0): RenderedBlock[] {
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const blocks: RenderedBlock[] = [];
	let state: CodeState = OUTSIDE_CODE;

	for (let index = 0; index < lines.length; index += 1) {
		const raw = lines[index]!;
		const line = firstLine + index;
		const { info, after } = classifyLine(raw, state, false);
		state = after;
		const last = blocks.at(-1);

		if (info.kind === 'code_fence') {
			if (after.inCode) blocks.push({ type: 'code', line, language: after.language, rows: [] });
		} else if (info.kind === 'code_content') {
			if (last?.type === 'code') last.rows.push({ line, text: raw });
		} else if (info.kind === 'heading') {
			const children = parseRenderedInline(raw.slice(info.prefix.length));
			blocks.push({ type: 'heading', line, level: info.headingLevel, children });
		} else if (info.kind === 'unordered_list_item' || info.kind === 'ordered_list_item') {
			const row = {
				line,
				prefix: info.prefix,
				level: info.listLevel - 1,
				children: parseRenderedInline(raw.slice(info.prefix.length))
			};
			if (last?.type === 'list') last.rows.push(row);
			else blocks.push({ type: 'list', line, rows: [row] });
		} else if (info.kind === 'quote') {
			// The whole quote is a page of its own, one `>` further in.
			const inside = [];
			let end = index;
			while (end < lines.length && classifyLine(lines[end]!, state, false).info.kind === 'quote') {
				inside.push(lines[end]!.replace(/^> ?/, ''));
				end += 1;
			}
			blocks.push({ type: 'quote', line, blocks: parseRendered(inside.join('\n'), line) });
			index = end - 1;
		} else if (raw.trim() === '') {
			blocks.push({ type: 'blank', line });
		} else {
			const image = parseImageLine(raw);
			if (image) {
				blocks.push({ type: 'image', line, ...image });
			} else if (DIVIDER.test(raw)) {
				blocks.push({ type: 'divider', line });
			} else if (raw.includes('|') && TABLE_RULE.test(lines[index + 1] ?? '')) {
				const rows: TableRow[] = [];
				let end = index + 2;
				while (end < lines.length && lines[end]!.includes('|')) {
					rows.push({ line: firstLine + end, cells: tableCells(lines[end]!) });
					end += 1;
				}
				blocks.push({ type: 'table', line, head: tableCells(raw), rows });
				index = end - 1;
			} else {
				// Line breaks stay where they were typed.
				const row = { line, children: parseRenderedInline(raw) };
				if (last?.type === 'paragraph') last.rows.push(row);
				else blocks.push({ type: 'paragraph', line, rows: [row] });
			}
		}
	}
	return blocks;
}

function tableCells(row: string) {
	const cells = [...row.trim().replace(/^\|/, '').matchAll(TABLE_CELL)];
	// The last match is always the nothing after the last cell.
	return cells
		.slice(0, -1)
		.map(([, cell]) => parseRenderedInline(cell!.trim().replaceAll('\\|', '|')));
}

const CODE = /^`([^`]+)`/;
const PAGE_LINK = /^\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/;
const WEB_LINK = /^\[([^[\]]+)\]\(([^\s()]+)\)/;
const BARE_LINK = /^https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"*]/;
const STRIKE = /^~~(?=\S)(.*?\S)~~/;

/** One line's text. Marks can hold others: `**bold with *italics* in it**`. */
export function parseRenderedInline(raw: string): RenderedInline[] {
	const nodes: RenderedInline[] = [];
	let plain = '';
	let index = 0;
	const add = (node: RenderedInline, length: number) => {
		if (plain) nodes.push({ type: 'text', text: plain });
		plain = '';
		nodes.push(node);
		index += length;
	};

	while (index < raw.length) {
		const rest = raw.slice(index);
		let match: RegExpExecArray | null;
		let href: string | null;
		if ((match = CODE.exec(rest))) {
			add({ type: 'code', text: match[1]! }, match[0].length);
		} else if ((match = PAGE_LINK.exec(rest)) && match[1]!.trim()) {
			const target = match[1]!.trim();
			add({ type: 'page_link', target, text: match[2]?.trim() || target }, match[0].length);
		} else if ((match = WEB_LINK.exec(rest)) && (href = webAddress(match[2]!))) {
			add({ type: 'link', href, children: parseRenderedInline(match[1]!) }, match[0].length);
		} else if (
			(match = BARE_LINK.exec(rest)) &&
			!/\w/.test(raw[index - 1] ?? '') &&
			(href = webAddress(match[0]))
		) {
			add({ type: 'link', href, children: [{ type: 'text', text: match[0] }] }, match[0].length);
		} else if ((match = STRIKE.exec(rest))) {
			add({ type: 'strike', children: parseRenderedInline(match[1]!) }, match[0].length);
		} else {
			const stars = parseStars(raw, index);
			if (stars) {
				add(stars.node, stars.length);
			} else {
				plain += raw[index];
				index += 1;
			}
		}
	}
	if (plain) nodes.push({ type: 'text', text: plain });
	return nodes;
}

function parseStars(raw: string, start: number) {
	for (const mark of ['***', '**', '*']) {
		if (!raw.startsWith(mark, start)) continue;
		const from = start + mark.length;
		const to = closingStars(raw, mark, from);
		if (to <= from || /[\s*]/.test(raw[from]!) || raw[to - 1] === ' ') continue;
		const children = parseRenderedInline(raw.slice(from, to));
		const node: RenderedInline =
			mark === '*'
				? { type: 'emphasis', children }
				: { type: 'strong', children: mark === '**' ? children : [{ type: 'emphasis', children }] };
		return { node, length: to + mark.length - start };
	}
	return null;
}

/** Where the stars that close `mark` begin, past pairs that belong to something inside; or -1. */
function closingStars(raw: string, mark: string, from: number) {
	for (let at = raw.indexOf(mark, from); at !== -1; at = raw.indexOf(mark, at)) {
		let end = at;
		while (raw[end] === '*') end += 1;
		const run = end - at;
		if (run === mark.length) return at;
		// Three close an inner mark and this one together, as in `**a *b***`.
		if (run > mark.length && run !== 2) return end - mark.length;
		at = end;
	}
	return -1;
}

/** An address a link may open, or null. A shared page is someone else's text, so only these. */
function webAddress(address: string) {
	try {
		const url = new URL(address);
		return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null;
	} catch {
		return null;
	}
}
