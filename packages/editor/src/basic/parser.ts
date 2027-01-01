import type {
	BlockNode,
	CodeBlock,
	FormattedNode,
	HeadingBlock,
	InlineNode,
	ListBlock,
	ListItemBlock,
	ParagraphBlock,
	QuoteBlock,
	QuoteLine,
	SourceRange,
	TextNode,
	WikiLinkNode
} from './ast';
import { TABLE_ROW } from './tables.ts';

export type LineKind =
	| 'paragraph'
	| 'heading'
	| 'quote'
	| 'unordered_list_item'
	| 'ordered_list_item'
	| 'code_fence'
	| 'code_content';

export interface EditorLine {
	id: string;
	index: number;
	raw: string;
	range: SourceRange;
	kind: LineKind;
	listLevel: number;
	listNumber: number;
	headingLevel: number;
	prefix: string;
	prefixRange: SourceRange | null;
	contentRange: SourceRange;
	inline: InlineNode[];
	codeBlockLanguage: string | null;
}

export interface EditorDocument {
	text: string;
	blocks: BlockNode[];
	lines: EditorLine[];
}

interface RawLine {
	index: number;
	text: string;
	start: number;
	end: number;
}

interface LinePrefixInfo {
	kind: Exclude<LineKind, 'code_content'>;
	listLevel: number;
	listNumber: number;
	headingLevel: number;
	prefix: string;
	language: string | null;
}

export function buildDocument(rawText: string): EditorDocument {
	const text = normalizeText(rawText);
	const rawLines = buildRawLines(text);
	const blocks = parseBlocks(rawLines);
	const lines = deriveLines(blocks);
	return { text, blocks, lines };
}

export function normalizeText(rawText: string): string {
	return rawText.replace(/\r\n?/g, '\n');
}

/**
 * The marks that start a quote line: `> `, once per level. A `>` with nothing after it is an empty
 * line of a quote; `>5` is text.
 */
export const QUOTE = /^>(?: ?>){0,9}(?: |$)/;

/**
 * A picture on a line of its own: `![caption](src)`. The line keeps its text, so offsets,
 * undo and sync are unchanged; the editor draws the picture above it and asks the host to
 * turn `src` (such as `photo:<id>`) into a URL it can show.
 */
export const IMAGE_LINE_PATTERN = /^!\[([^\]\n]*)\]\(([^()\s]+)\)[ \t]*$/;

export function parseImageLine(raw: string): { alt: string; src: string } | null {
	const match = IMAGE_LINE_PATTERN.exec(raw);
	return match ? { alt: match[1], src: match[2] } : null;
}

/** A list line's start: the spaces that nest it, its dash or number, and the space after. */
export function splitListPrefix(prefix: string) {
	const [, indent = '', mark = '', space = ''] = /^(\s*)(\S*)(\s*)$/.exec(prefix) ?? [];
	return { indent, mark, space };
}

export function renderEditorLine(line: EditorLine): string {
	const image = line.kind === 'paragraph' ? parseImageLine(line.raw) : null;
	if (image) {
		const altEnd = 2 + image.alt.length;
		const source =
			`<span class="syntax-marker">![</span>${renderEditorText(image.alt)}` +
			`<span class="syntax-marker image-target">${escapeHtml(line.raw.slice(altEnd))}</span>`;
		return (
			`<div class="line image" data-line-id="${line.id}">` +
			`<span class="image-frame" contenteditable="false"><img data-src="${escapeAttribute(image.src)}" alt="${escapeAttribute(image.alt)}" draggable="false"></span>` +
			`<span class="image-source">${source}</span></div>`
		);
	}
	const prefix = line.prefixRange ? renderEditorText(line.prefix) : '';
	const content = line.kind.startsWith('code_')
		? renderEditorText(line.raw.slice(line.prefix.length))
		: renderEditorInline(line.inline);
	const body = prefix + (content || (line.raw.length === 0 ? '<br>' : ''));

	if (line.kind === 'ordered_list_item' || line.kind === 'unordered_list_item') {
		const { indent, mark, space } = splitListPrefix(line.prefix);
		const prefixWidth = mark.length + space.length;
		const ordered = line.kind === 'ordered_list_item';
		// A dash is monospace with the spaces before it; a number is in the text's own font. The
		// space after stays outside, as in a quote below.
		const marker = (text: string) =>
			text && `<span class="list-marker">${renderEditorText(text)}</span>`;
		const drawn = ordered
			? `${marker(indent)}<span class="list-number">${renderEditorText(mark)}</span>`
			: marker(indent + mark);
		const body = drawn + space + content;
		return `<div class="line list${ordered ? ' ordered' : ''}" data-line-id="${line.id}" style="--list-level: ${line.listLevel - 1}; --prefix-width: ${prefixWidth}">${body}</div>`;
	}

	if (line.kind === 'quote') {
		// The space after the marks stays outside their element, so words typed after it are in
		// plain text of their own from the first letter, which a device's corrections rely on.
		const marks = line.prefix.trimEnd();
		const body = `<span class="syntax-marker quote-marker">${renderEditorText(marks)}</span>${line.prefix.slice(marks.length)}${content}`;
		return `<div class="line quote" data-line-id="${line.id}" style="--prefix-width: ${line.prefix.length}">${body}</div>`;
	}

	if (line.kind === 'heading') {
		return `<div class="line heading" data-line-id="${line.id}">${body}</div>`;
	}

	if (line.kind === 'code_fence' || line.kind === 'code_content') {
		return `<div class="line code ${line.kind}" data-line-id="${line.id}">${body}</div>`;
	}

	// A table's columns are lined up with spaces, so its rows are drawn in monospace.
	const table = line.kind === 'paragraph' && TABLE_ROW.test(line.raw) ? ' table' : '';
	return `<div class="line${table}" data-line-id="${line.id}">${body}</div>`;
}

export function renderSelectionHtml(document: EditorDocument, start: number, end: number): string {
	if (start >= end) return '';

	const parts = document.blocks
		.map((block) => renderBlockSelection(document.text, block, start, end))
		.filter(Boolean);

	return `<div style="white-space: pre-wrap;">${parts.join('')}</div>`;
}

export function findLineIndex(lines: EditorLine[], offset: number): number {
	if (lines.length === 0) return 0;

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const nextStart = index + 1 < lines.length ? lines[index + 1].range.start : line.range.end + 1;
		if (offset < nextStart) return index;
	}

	return lines.length - 1;
}

export function getLineRenderSignature(line: EditorLine): string {
	return [
		line.kind,
		line.raw,
		line.prefix,
		line.listLevel,
		line.listNumber,
		line.headingLevel,
		line.codeBlockLanguage ?? ''
	].join('\u0001');
}

function buildRawLines(text: string): RawLine[] {
	const split = text.split('\n');
	const lines: RawLine[] = [];
	let offset = 0;

	for (let index = 0; index < split.length; index++) {
		const line = split[index];
		lines.push({
			index,
			text: line,
			start: offset,
			end: offset + line.length
		});
		offset += line.length + 1;
	}

	return lines;
}

function parseBlocks(lines: RawLine[]): BlockNode[] {
	return parseBlockSequence(lines, 0, 0).blocks;
}

function parseBlockSequence(lines: RawLine[], startIndex: number, listLevel: number) {
	const blocks: BlockNode[] = [];
	let index = startIndex;

	while (index < lines.length) {
		const line = lines[index];
		const prefix = parsePrefix(line.text);

		if (listLevel > 0) {
			if (line.text.trim() === '') break;
			if (prefix.kind === 'code_fence') {
				const parsed = parseCodeBlock(lines, index);
				blocks.push(parsed.block);
				index = parsed.nextIndex;
				continue;
			}
			if (
				(prefix.kind !== 'ordered_list_item' && prefix.kind !== 'unordered_list_item') ||
				prefix.listLevel < listLevel
			) {
				break;
			}
		}

		if (prefix.kind === 'code_fence') {
			const parsed = parseCodeBlock(lines, index);
			blocks.push(parsed.block);
			index = parsed.nextIndex;
			continue;
		}

		if (prefix.kind === 'ordered_list_item' || prefix.kind === 'unordered_list_item') {
			const parsed = parseList(lines, index, prefix.listLevel, prefix.kind === 'ordered_list_item');
			blocks.push(parsed.block);
			index = parsed.nextIndex;
			continue;
		}

		if (prefix.kind === 'heading') {
			blocks.push(parseHeading(line, prefix));
			index += 1;
			continue;
		}

		if (prefix.kind === 'quote') {
			const parsed = parseQuote(lines, index, 1);
			blocks.push(parsed.block);
			index = parsed.nextIndex;
			continue;
		}

		blocks.push(parseParagraph(line));
		index += 1;
	}

	return { blocks, nextIndex: index };
}

function parseList(lines: RawLine[], startIndex: number, level: number, ordered: boolean) {
	const items: ListItemBlock[] = [];
	let index = startIndex;

	while (index < lines.length) {
		const line = lines[index];
		const prefix = parsePrefix(line.text);
		if (
			(prefix.kind !== 'ordered_list_item' && prefix.kind !== 'unordered_list_item') ||
			prefix.listLevel < level ||
			(prefix.listLevel === level && (prefix.kind === 'ordered_list_item') !== ordered)
		) {
			break;
		}

		if (prefix.listLevel > level) {
			break;
		}

		const itemStart = line.start;
		const itemPrefixLength = prefix.prefix.length;
		const item: ListItemBlock = {
			type: 'list_item',
			range: { start: itemStart, end: line.end },
			lineRange: { start: line.start, end: line.end },
			level,
			ordered,
			number: prefix.listNumber,
			prefix: prefix.prefix,
			raw: line.text,
			inline: parseInline(line.text.slice(itemPrefixLength), line.start + itemPrefixLength),
			children: []
		};

		index += 1;
		const childParsed = parseBlockSequence(lines, index, level + 1);
		item.children = childParsed.blocks;
		const childEnd =
			item.children.length > 0 ? item.children[item.children.length - 1].range.end : item.range.end;
		item.range = { start: itemStart, end: childEnd };
		items.push(item);
		index = childParsed.nextIndex;
	}

	return {
		block: {
			type: 'list',
			range: {
				start: items[0]?.range.start ?? lines[startIndex].start,
				end: items[items.length - 1]?.range.end ?? lines[startIndex].end
			},
			level,
			ordered,
			items
		} satisfies ListBlock,
		nextIndex: index
	};
}

function parseCodeBlock(lines: RawLine[], startIndex: number) {
	const openLine = lines[startIndex];
	const openPrefix = parsePrefix(openLine.text);
	const contentLines: CodeBlock['lines'] = [];
	let closeFence: string | null = null;
	let closeLine: string | null = null;
	let end = openLine.end;
	let index = startIndex + 1;

	while (index < lines.length) {
		const line = lines[index];
		const prefix = parsePrefix(line.text);
		if (prefix.kind === 'code_fence') {
			closeFence = prefix.prefix;
			closeLine = line.text;
			end = line.end;
			index += 1;
			break;
		}

		contentLines.push({
			range: { start: line.start, end: line.end },
			text: line.text
		});
		end = line.end;
		index += 1;
	}

	return {
		block: {
			type: 'code_block',
			range: { start: openLine.start, end },
			language: openPrefix.language,
			openFence: openPrefix.prefix,
			closeFence,
			openLine: openLine.text,
			closeLine,
			lines: contentLines
		} satisfies CodeBlock,
		nextIndex: index
	};
}

function parseHeading(line: RawLine, prefix: LinePrefixInfo): HeadingBlock {
	const contentStart = line.start + prefix.prefix.length;
	return {
		type: 'heading',
		range: { start: line.start, end: line.end },
		raw: line.text,
		level: prefix.headingLevel,
		prefix: prefix.prefix,
		inline: parseInline(line.text.slice(prefix.prefix.length), contentStart)
	};
}

function parseQuote(lines: RawLine[], startIndex: number, level: number) {
	const children: QuoteBlock['children'] = [];
	let index = startIndex;

	while (index < lines.length) {
		const line = lines[index];
		const { kind, prefix } = parsePrefix(line.text);
		const lineLevel = kind === 'quote' ? prefix.replaceAll(' ', '').length : 0;
		if (lineLevel < level) break;
		if (lineLevel > level) {
			const parsed = parseQuote(lines, index, level + 1);
			children.push(parsed.block);
			index = parsed.nextIndex;
			continue;
		}
		children.push({
			type: 'quote_line',
			range: { start: line.start, end: line.end },
			raw: line.text,
			prefix,
			inline: parseInline(line.text.slice(prefix.length), line.start + prefix.length)
		} satisfies QuoteLine);
		index += 1;
	}

	return {
		block: {
			type: 'quote',
			range: { start: lines[startIndex].start, end: lines[index - 1].end },
			level,
			children
		} satisfies QuoteBlock,
		nextIndex: index
	};
}

function parseParagraph(line: RawLine): ParagraphBlock {
	return {
		type: 'paragraph',
		range: { start: line.start, end: line.end },
		raw: line.text,
		inline: parseInline(line.text, line.start)
	};
}

function deriveLines(blocks: BlockNode[]): EditorLine[] {
	const lines: EditorLine[] = [];

	for (const block of blocks) {
		appendBlockLines(block, lines);
	}

	return lines.map((line, index) => ({
		...line,
		id: `line-${index}`,
		index
	}));
}

function appendBlockLines(block: BlockNode, lines: EditorLine[]) {
	if (block.type === 'paragraph') {
		lines.push(createBaseLine(block.raw, block.range, 'paragraph', '', null, block.inline));
		return;
	}

	if (block.type === 'heading') {
		lines.push(
			createBaseLine(
				block.raw,
				block.range,
				'heading',
				block.prefix,
				null,
				block.inline,
				0,
				0,
				block.level
			)
		);
		return;
	}

	if (block.type === 'quote') {
		for (const child of block.children) {
			if (child.type === 'quote') appendBlockLines(child, lines);
			else {
				lines.push(
					createBaseLine(child.raw, child.range, 'quote', child.prefix, null, child.inline)
				);
			}
		}
		return;
	}

	if (block.type === 'code_block') {
		// The fence lines keep their text as written, trailing spaces and all, so the drawn line
		// holds every character of the source and offsets past it stay right.
		lines.push(
			createBaseLine(
				block.openLine,
				{ start: block.range.start, end: block.range.start + block.openLine.length },
				'code_fence',
				block.openFence,
				block.language,
				[]
			)
		);

		for (const line of block.lines) {
			lines.push(createBaseLine(line.text, line.range, 'code_content', '', block.language, []));
		}

		if (block.closeFence && block.closeLine !== null) {
			const closeStart = block.range.end - block.closeLine.length;
			lines.push(
				createBaseLine(
					block.closeLine,
					{ start: closeStart, end: block.range.end },
					'code_fence',
					block.closeFence,
					block.language,
					[]
				)
			);
		}
		return;
	}

	if (block.type === 'list') {
		for (const item of block.items) {
			lines.push(
				createBaseLine(
					item.raw,
					item.lineRange,
					item.ordered ? 'ordered_list_item' : 'unordered_list_item',
					item.prefix,
					null,
					item.inline,
					item.level,
					item.number
				)
			);
			for (const child of item.children) {
				appendBlockLines(child, lines);
			}
		}
	}
}

function createBaseLine(
	raw: string,
	range: SourceRange,
	kind: LineKind,
	prefix: string,
	codeBlockLanguage: string | null,
	inline: InlineNode[],
	listLevel = 0,
	listNumber = 0,
	headingLevel = 0
): EditorLine {
	const contentStart = range.start + prefix.length;
	return {
		id: '',
		index: 0,
		raw,
		range,
		kind,
		listLevel,
		listNumber,
		headingLevel,
		prefix,
		prefixRange: prefix.length > 0 ? { start: range.start, end: contentStart } : null,
		contentRange: { start: contentStart, end: range.end },
		inline,
		codeBlockLanguage
	};
}

function parsePrefix(raw: string): LinePrefixInfo {
	const codeFenceMatch = raw.match(/^```([A-Za-z0-9_-]+)?\s*$/);
	if (codeFenceMatch) {
		return {
			kind: 'code_fence',
			listLevel: 0,
			listNumber: 0,
			headingLevel: 0,
			prefix: '```',
			language: codeFenceMatch[1] ?? null
		};
	}

	const unorderedMatch = raw.match(/^((?: {4})*)- /);
	if (unorderedMatch) {
		return {
			kind: 'unordered_list_item',
			listLevel: unorderedMatch[1].length / 4 + 1,
			listNumber: 0,
			headingLevel: 0,
			prefix: unorderedMatch[0],
			language: null
		};
	}

	const orderedMatch = raw.match(/^((?: {4})*)(\d+)\. /);
	if (orderedMatch) {
		return {
			kind: 'ordered_list_item',
			listLevel: orderedMatch[1].length / 4 + 1,
			listNumber: Number.parseInt(orderedMatch[2], 10),
			headingLevel: 0,
			prefix: orderedMatch[0],
			language: null
		};
	}

	const headingMatch = raw.match(/^(#{1,6})\s+/);
	if (headingMatch) {
		return {
			kind: 'heading',
			listLevel: 0,
			listNumber: 0,
			headingLevel: headingMatch[1].length,
			prefix: headingMatch[0],
			language: null
		};
	}

	const quoteMatch = raw.match(QUOTE);
	if (quoteMatch) {
		return {
			kind: 'quote',
			listLevel: 0,
			listNumber: 0,
			headingLevel: 0,
			prefix: quoteMatch[0],
			language: null
		};
	}

	return {
		kind: 'paragraph',
		listLevel: 0,
		listNumber: 0,
		headingLevel: 0,
		prefix: '',
		language: null
	};
}

/** Inline nodes of a line's text, with ranges counted from `startOffset`. */
export function parseInlineText(raw: string, startOffset: number): InlineNode[] {
	return parseInline(raw, startOffset);
}

function parseInline(raw: string, startOffset: number): InlineNode[] {
	const inline: InlineNode[] = [];
	let index = 0;

	while (index < raw.length) {
		const wikiLink = parseWikiLink(raw, startOffset, index);
		if (wikiLink) {
			inline.push(wikiLink.node);
			index = wikiLink.nextIndex;
			continue;
		}
		const formattedNode = parseFormattedNode(raw, startOffset, index);
		if (formattedNode) {
			inline.push(formattedNode.node);
			index = formattedNode.nextIndex;
			continue;
		}

		let nextMarker = raw.length;
		const starIndex = raw.indexOf('*', index);
		if (starIndex !== -1) nextMarker = starIndex;
		const backtickIndex = raw.indexOf('`', index);
		if (backtickIndex !== -1) nextMarker = Math.min(nextMarker, backtickIndex);
		const linkIndex = raw.indexOf('[[', index);
		if (linkIndex !== -1) nextMarker = Math.min(nextMarker, linkIndex);

		if (nextMarker === index) {
			inline.push({
				type: 'text',
				range: { start: startOffset + index, end: startOffset + index + 1 },
				text: raw[index]
			} satisfies TextNode);
			index += 1;
			continue;
		}

		const text = raw.slice(index, nextMarker);
		inline.push({
			type: 'text',
			range: { start: startOffset + index, end: startOffset + nextMarker },
			text
		} satisfies TextNode);
		index = nextMarker;
	}

	return inline;
}

/** `[[target]]` or `[[target|label]]` on one line, with no brackets inside. */
function parseWikiLink(raw: string, startOffset: number, index: number) {
	if (!raw.startsWith('[[', index)) return null;
	const close = raw.indexOf(']]', index + 2);
	if (close === -1) return null;
	const inner = raw.slice(index + 2, close);
	if (/[[\]]/.test(inner)) return null;
	const pipe = inner.indexOf('|');
	const target = pipe === -1 ? inner : inner.slice(0, pipe);
	const label = pipe === -1 ? null : inner.slice(pipe + 1);
	if (!target.trim()) return null;
	const innerStart = startOffset + index + 2;
	const contentRange =
		pipe === -1
			? { start: innerStart, end: innerStart + inner.length }
			: { start: innerStart + pipe + 1, end: innerStart + inner.length };
	return {
		node: {
			type: 'wiki_link',
			range: { start: startOffset + index, end: startOffset + close + 2 },
			contentRange,
			target,
			label,
			text: label?.trim() || target.trim()
		} satisfies WikiLinkNode,
		nextIndex: close + 2
	};
}

function parseFormattedNode(raw: string, startOffset: number, index: number) {
	for (const marker of ['`', '***', '**', '*'] as const) {
		if (!raw.startsWith(marker, index)) continue;

		const close = raw.indexOf(marker, index + marker.length);
		if (close === -1) continue;

		const contentStart = index + marker.length;
		const contentEnd = close;
		if (contentStart >= contentEnd) continue;
		if (marker !== '`' && (raw[contentStart] === ' ' || raw[contentEnd - 1] === ' ')) continue;

		const type =
			marker === '`'
				? 'code'
				: marker === '***'
					? 'strong_emphasis'
					: marker === '**'
						? 'strong'
						: 'emphasis';

		return {
			node: {
				type,
				range: {
					start: startOffset + index,
					end: startOffset + close + marker.length
				},
				contentRange: {
					start: startOffset + contentStart,
					end: startOffset + contentEnd
				},
				marker,
				text: raw.slice(contentStart, contentEnd)
			} satisfies FormattedNode,
			nextIndex: close + marker.length
		};
	}

	return null;
}

function renderEditorInline(inline: InlineNode[]): string {
	return inline
		.map((node) => {
			if (node.type === 'text') {
				return renderEditorText(node.text);
			}

			if (node.type === 'wiki_link') return renderWikiLink(node);

			const content = escapeHtml(node.text);

			if (node.type === 'code') {
				const marker = `<span class="syntax-marker code-marker">${escapeHtml(node.marker)}</span>`;
				return `<code class="inline-code">${marker}${content}${marker}</code>`;
			}

			const marker = `<span class="syntax-marker">${escapeHtml(node.marker)}</span>`;

			if (node.type === 'emphasis') {
				return `${marker}<em>${content}</em>${marker}`;
			}

			if (node.type === 'strong') {
				return `${marker}<strong>${content}</strong>${marker}`;
			}

			return `${marker}<strong><em>${content}</em></strong>${marker}`;
		})
		.join('');
}

/** Every character of the source stays in the DOM; the target is shown quietly. */
function renderWikiLink(node: WikiLinkNode): string {
	const marker = (text: string) => `<span class="syntax-marker wiki-marker">${text}</span>`;
	const inner =
		node.label === null
			? `<span class="wiki-label">${escapeHtml(node.target)}</span>`
			: `<span class="wiki-target">${escapeHtml(node.target)}</span>${marker('|')}` +
				`<span class="wiki-label">${escapeHtml(node.label)}</span>`;
	const target = escapeAttribute(node.target.trim());
	const body = `${marker('[[')}${inner}${marker(']]')}`;
	return `<span class="wiki-link" data-wiki-target="${target}">${body}</span>`;
}

function renderBlockSelection(
	sourceText: string,
	block: BlockNode | QuoteLine,
	start: number,
	end: number
): string {
	if (end <= block.range.start || start >= block.range.end) return '';

	if (block.type === 'paragraph' || block.type === 'quote_line') {
		return `<p>${renderSemanticInlineSelection(sourceText, block.inline, start, end) || '<br>'}</p>`;
	}

	if (block.type === 'heading') {
		const tag = `h${block.level}`;
		return `<${tag}>${renderSemanticInlineSelection(sourceText, block.inline, start, end) || '<br>'}</${tag}>`;
	}

	if (block.type === 'quote') {
		const parts = block.children.map((child) =>
			renderBlockSelection(sourceText, child, start, end)
		);
		return `<blockquote>${parts.join('')}</blockquote>`;
	}

	if (block.type === 'code_block') {
		const codeParts: string[] = [];
		for (const line of block.lines) {
			if (end <= line.range.start || start >= line.range.end) continue;
			codeParts.push(escapeHtmlForClipboard(sliceRange(sourceText, line.range, start, end)));
		}
		return `<pre><code>${codeParts.join('\n')}</code></pre>`;
	}

	const tag = block.ordered ? 'ol' : 'ul';
	const items = block.items
		.map((item) => renderListItemSelection(sourceText, item, start, end))
		.filter(Boolean)
		.join('');
	return items ? `<${tag}>${items}</${tag}>` : '';
}

function renderListItemSelection(
	sourceText: string,
	item: ListItemBlock,
	start: number,
	end: number
): string {
	if (end <= item.range.start || start >= item.range.end) return '';

	const parts: string[] = [];
	const itemInline = renderSemanticInlineSelection(sourceText, item.inline, start, end);
	parts.push(itemInline || '<br>');

	for (const child of item.children) {
		const childHtml = renderBlockSelection(sourceText, child, start, end);
		if (childHtml) parts.push(childHtml);
	}

	return `<li>${parts.join('')}</li>`;
}

function renderSemanticInlineSelection(
	sourceText: string,
	inline: InlineNode[],
	start: number,
	end: number
): string {
	if (start >= end) return '';

	const parts: string[] = [];

	for (const node of inline) {
		if (node.type === 'text') {
			const slice = sliceRange(sourceText, node.range, start, end);
			if (slice) parts.push(escapeHtmlForClipboard(slice));
			continue;
		}

		if (node.type === 'wiki_link') {
			// Copied as written, so pasting it back keeps the link.
			const slice = sliceRange(sourceText, node.range, start, end);
			if (slice) parts.push(escapeHtmlForClipboard(slice));
			continue;
		}

		const innerSlice = sliceRange(sourceText, node.contentRange, start, end);
		if (!innerSlice) continue;

		if (node.type === 'emphasis') {
			parts.push(`<em>${escapeHtmlForClipboard(innerSlice)}</em>`);
			continue;
		}

		if (node.type === 'strong') {
			parts.push(`<strong>${escapeHtmlForClipboard(innerSlice)}</strong>`);
			continue;
		}

		if (node.type === 'code') {
			parts.push(`<code>${escapeHtmlForClipboard(innerSlice)}</code>`);
			continue;
		}

		parts.push(`<strong><em>${escapeHtmlForClipboard(innerSlice)}</em></strong>`);
	}

	return parts.join('');
}

function sliceRange(
	sourceText: string,
	range: SourceRange,
	selectionStart: number,
	selectionEnd: number
): string {
	const start = Math.max(range.start, selectionStart);
	const end = Math.min(range.end, selectionEnd);
	if (start >= end) return '';
	return sourceText.slice(start, end);
}

function renderEditorText(text: string): string {
	return text.length === 0 ? '' : escapeHtml(text);
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(text: string): string {
	return escapeHtml(text).replace(/"/g, '&quot;');
}

function escapeHtmlForClipboard(text: string): string {
	return escapeHtml(text).replace(/ /g, '&nbsp;').replace(/\t/g, '&nbsp;&nbsp;&nbsp;&nbsp;');
}
