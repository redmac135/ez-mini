import type { ListContext } from './lists';
import type { SelectionRange, TextChange } from './text';

/**
 * Tables stay plain Markdown. Tab, Shift+Tab and Enter move between cells and write the table
 * again with its columns lined up; typing in a cell is ordinary typing. Nothing here runs for a
 * line that doesn't start with a pipe.
 */
export type TableMove = 'next' | 'previous' | 'down';

type Align = 'left' | 'right' | 'center' | 'none';

/** A line that starts with a pipe. */
export const TABLE_ROW = /^\s*\|/;
const RULE_CELL = /^\s*:?-+:?\s*$/;
/** One cell's text: a pipe that is escaped, in `code` or in a [[page|link]] doesn't end it. */
const CELL = /(?:\\.|`[^`]*`|\[\[[^[\]]*\]\]|[^|])*/y;
const MIN_WIDTH = 3;

/**
 * The cells of a table row, as written, and where each starts. `closed` is whether the row ends
 * with a pipe. The rendered view reads its rows here too, also those with no pipe at the start.
 */
export function readTableRow(line: string) {
	const cells: string[] = [];
	const starts: number[] = [];
	let start = TABLE_ROW.exec(line)?.[0].length ?? 0;
	for (;;) {
		CELL.lastIndex = start;
		const cell = CELL.exec(line)![0];
		const end = start + cell.length;
		const closed = end < line.length;
		if (!closed && cell.trim() === '') return { cells, starts, closed: true };
		cells.push(cell);
		starts.push(start);
		if (!closed) return { cells, starts, closed: false };
		start = end + 1;
	}
}

/**
 * Moves the caret from the cell it is in, and lines the table up. Enter under a first row that has
 * no row of dashes yet adds it. Null when the caret is not in a table, so the key does what it
 * does elsewhere.
 */
export function moveInTable(
	text: string,
	selection: SelectionRange,
	move: TableMove,
	context?: ListContext
): TextChange | null {
	const caretLine = lineAt(text, selection.start);
	if (!TABLE_ROW.test(caretLine.text) || selection.end > caretLine.end) return null;
	if (context?.inCode?.(selection.start)) return null;

	// The lines around the caret that start with a pipe.
	const lines = [caretLine];
	while (lines[0]!.start > 0) {
		const above = lineAt(text, lines[0]!.start - 1);
		if (!TABLE_ROW.test(above.text)) break;
		lines.unshift(above);
	}
	while (lines.at(-1)!.end < text.length) {
		const below = lineAt(text, lines.at(-1)!.end + 1);
		if (!TABLE_ROW.test(below.text)) break;
		lines.push(below);
	}

	// A table starts on the line above its dashes; without dashes, on the first line.
	const parsed = lines.map((line) => ({ ...line, ...readTableRow(line.text) }));
	const ruleAt = parsed.findIndex(({ cells }) => cells.length > 0 && cells.every(isRuleCell));
	if (ruleAt === 0) return null;
	const table = ruleAt > 0 ? parsed.slice(ruleAt - 1) : parsed;
	const caretRow = table.findIndex(({ start }) => start === caretLine.start);
	if (caretRow === -1) return null;
	const header = table[0]!;
	if (ruleAt === -1 && !canStartTable(header, move)) return null;

	// At the very start of a table, keys act on the line, so there is a way to write above it.
	const caret = selection.start - caretLine.start;
	const onHeader = caretRow === 0;
	const indent = header.text.slice(0, header.text.indexOf('|'));
	if (onHeader && selection.start === selection.end && caret <= indent.length) {
		return null;
	}

	const onRule = ruleAt > 0 && caretRow === 1;
	const aligns = ruleAt > 0 ? table[1]!.cells.map(readAlign) : [];
	const rows = table
		.filter((_, index) => ruleAt === -1 || index !== 1)
		.map(({ text, cells }) => ({
			indent: text.slice(0, text.indexOf('|')),
			cells: cells.map((cell) => cell.trim())
		}));

	// A last column with nothing in it goes away once the caret leaves it.
	let columns = rows.reduce((most, { cells }) => Math.max(most, cells.length), 1);
	while (columns > 1 && rows.every(({ cells }) => !cells[columns - 1])) columns -= 1;

	// The rule counts as the end of the first row: Tab and Enter go below it, Shift+Tab above it.
	let row = ruleAt > 0 && caretRow > 0 ? caretRow - 1 : caretRow;
	let column = onRule ? columns : table[caretRow]!.starts.findLastIndex((at) => at <= caret);
	column = Math.max(0, column);

	if (move === 'previous') {
		if (column > 0) column = Math.min(column, columns) - 1;
		else if (row > 0) [row, column] = [row - 1, columns - 1];
	} else if (move === 'next') {
		if (column === columns - 1 && onHeader) columns += 1;
		if (column < columns - 1) column += 1;
		else [row, column] = [row + 1, 0];
	} else {
		const last = row === rows.length - 1;
		if (last && row > 0 && rows[row]!.cells.every((cell) => !cell)) {
			// Enter on an empty last row leaves the table, as it leaves a list or a quote.
			rows.pop();
			const written = writeTable(rows, columns, true, aligns).text;
			const after = header.start + written.length + 1;
			return {
				text: text.slice(0, header.start) + written + '\n' + text.slice(table.at(-1)!.end),
				selectionStart: after,
				selectionEnd: after
			};
		}
		// A new row starts at its first cell; going down through rows stays in the column.
		row += 1;
		if (last || column >= columns) column = 0;
	}
	if (row === rows.length) rows.push({ indent, cells: [] });

	const written = writeTable(rows, columns, ruleAt > 0 || rows.length > 1, aligns);
	const target = written.places[row]![column]!;
	const start = header.start + target.start;
	return {
		text: text.slice(0, header.start) + written.text + text.slice(table.at(-1)!.end),
		// What a cell holds is selected, so typing replaces it and an arrow key keeps it.
		selectionStart: start,
		selectionEnd: start + target.length
	};
}

/**
 * Whether a line without dashes under it is meant as a table. Tab needs a first cell. Enter also
 * needs the closing pipe and evenly written cells, so `|x| + |y|` stays a line of text.
 */
function canStartTable({ cells, closed }: ReturnType<typeof readTableRow>, move: TableMove) {
	if (!cells.some((cell) => cell.trim())) return false;
	if (move !== 'down') return true;
	const spaced = cells.filter((cell) => /^\s/.test(cell)).length;
	return closed && (spaced === cells.length || (spaced === 0 && cells.length > 1));
}

/** The table's text with every column as wide as its widest cell, and where each cell's text is. */
function writeTable(
	rows: { indent: string; cells: string[] }[],
	columns: number,
	withRule: boolean,
	aligns: Align[]
) {
	const widths = Array.from({ length: columns }, (_, column) =>
		rows.reduce((width, { cells }) => Math.max(width, textWidth(cells[column] ?? '')), MIN_WIDTH)
	);
	let text = '';
	const places = rows.map(({ indent, cells }, row) => {
		text += `${row > 0 ? '\n' : ''}${indent}|`;
		const cellPlaces = widths.map((width, column) => {
			const cell = cells[column] ?? '';
			const room = width - textWidth(cell);
			const align = cell ? aligns[column] : 'left';
			const before = align === 'right' ? room : align === 'center' ? room >> 1 : 0;
			const start = text.length + 1 + before;
			text += ` ${' '.repeat(before)}${cell}${' '.repeat(room - before)} |`;
			return { start, length: cell.length };
		});
		if (row === 0 && withRule) {
			const rule = widths.map((width, column) => ruleText(width, aligns[column]));
			text += `\n${indent}| ${rule.join(' | ')} |`;
		}
		return cellPlaces;
	});
	return { text, places };
}

function isRuleCell(cell: string) {
	return RULE_CELL.test(cell);
}

function readAlign(cell: string): Align {
	const rule = cell.trim();
	const right = rule.endsWith(':');
	if (rule.startsWith(':')) return right ? 'center' : 'left';
	return right ? 'right' : 'none';
}

function ruleText(width: number, align: Align = 'none') {
	const left = align === 'left' || align === 'center' ? ':' : '';
	const right = align === 'right' || align === 'center' ? ':' : '';
	return left + '-'.repeat(width - left.length - right.length) + right;
}

/** East Asian letters and emoji take two columns of a fixed-width font. */
const WIDE =
	/^(?:[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\p{Emoji}\ufe0f)/u;
const PLAIN = /^[\u0020-\u007e]*$/;

/** How many columns of a fixed-width font a text takes. */
export function textWidth(text: string) {
	if (PLAIN.test(text)) return text.length;
	let width = 0;
	for (const { segment } of new Intl.Segmenter().segment(text)) width += WIDE.test(segment) ? 2 : 1;
	return width;
}

function lineAt(text: string, position: number) {
	const start = position === 0 ? 0 : text.lastIndexOf('\n', position - 1) + 1;
	const newline = text.indexOf('\n', position);
	const end = newline === -1 ? text.length : newline;
	return { start, end, text: text.slice(start, end) };
}
