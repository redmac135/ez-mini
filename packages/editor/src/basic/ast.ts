export interface SourceRange {
	start: number;
	end: number;
}

export interface TextNode {
	type: 'text';
	range: SourceRange;
	text: string;
}

export interface FormattedNode {
	type: 'emphasis' | 'strong' | 'strong_emphasis' | 'code';
	range: SourceRange;
	contentRange: SourceRange;
	marker: string;
	text: string;
}

/**
 * A link to another page, `[[target|label]]` or `[[target]]`. `text` is what the link reads
 * as (the label, or the target without one), so code that only shows text can use it as is.
 */
export interface WikiLinkNode {
	type: 'wiki_link';
	range: SourceRange;
	/** Where the label is in the source; the target's range when there is no label. */
	contentRange: SourceRange;
	/** The target and label exactly as written; trim them to resolve the link. */
	target: string;
	label: string | null;
	text: string;
}

export type InlineNode = TextNode | FormattedNode | WikiLinkNode;

export interface ParagraphBlock {
	type: 'paragraph';
	range: SourceRange;
	raw: string;
	inline: InlineNode[];
}

export interface HeadingBlock {
	type: 'heading';
	range: SourceRange;
	raw: string;
	level: number;
	prefix: string;
	inline: InlineNode[];
}

export interface CodeBlock {
	type: 'code_block';
	range: SourceRange;
	language: string | null;
	openFence: string;
	closeFence: string | null;
	/** The opening and closing fence lines as written. */
	openLine: string;
	closeLine: string | null;
	lines: Array<{
		range: SourceRange;
		text: string;
	}>;
}

export interface ListItemBlock {
	type: 'list_item';
	range: SourceRange;
	lineRange: SourceRange;
	level: number;
	ordered: boolean;
	number: number;
	prefix: string;
	raw: string;
	inline: InlineNode[];
	children: BlockNode[];
}

export interface ListBlock {
	type: 'list';
	range: SourceRange;
	level: number;
	ordered: boolean;
	items: ListItemBlock[];
}

export interface QuoteLine {
	type: 'quote_line';
	range: SourceRange;
	raw: string;
	/** The quote marks and the space after them, `> `, as written. */
	prefix: string;
	inline: InlineNode[];
}

/** Quote lines in a row. Lines with more marks than `level` are a quote inside this one. */
export interface QuoteBlock {
	type: 'quote';
	range: SourceRange;
	level: number;
	children: Array<QuoteLine | QuoteBlock>;
}

export type BlockNode = ParagraphBlock | HeadingBlock | CodeBlock | ListBlock | QuoteBlock;
