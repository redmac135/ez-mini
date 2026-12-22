/**
 * A small Vim engine for the editor (issue #53). It works on the editor's text and selection
 * and returns what to change; the editor applies it, so undo, sync and collaborators see
 * ordinary edits.
 *
 * Normal mode: counts; h j k l, w b e, 0 ^ $, gg G; i a I A o O; x X, r, J, ~;
 * d c y with a motion, dd cc yy, D C Y; p P; u and Ctrl+R; v and V for visual mode; and
 * `:` commands (:w, :q, :wq, :x and a line number). Keys with Ctrl or Cmd, other than
 * Ctrl+R and Ctrl+[, are left to the app. Macros and `.` are in vim-input.ts.
 */

export type VimMode = 'normal' | 'insert' | 'visual' | 'visual-line' | 'command';

export interface VimState {
	mode: VimMode;
	/** Keys of a command not finished yet, such as `2d` or `g`. */
	pending: string;
	register: { text: string; linewise: boolean };
	/** Where a visual selection started, and the end that moves. */
	anchor: number;
	head: number;
	/** The `:` line being typed. */
	commandLine: string;
	/** The column j and k keep to. */
	column: number | null;
	/** A `q` or `@` waiting for its register, with the count typed before it. */
	awaiting: { kind: 'q' | '@'; count: number } | null;
	/** The register a macro is being recorded into, and the keys so far. */
	recording: string | null;
	recorded: VimKey[];
	macros: Record<string, VimKey[]>;
	lastMacro: string | null;
	/** The keys of the last change, for `.`; and of the change being typed now. */
	lastChange: VimKey[];
	changeKeys: VimKey[] | null;
	changeMade: boolean;
}

export interface VimSelection {
	start: number;
	end: number;
}

export interface VimResult {
	vim: VimState;
	/** The key belongs to Vim; the browser must not act on it. */
	consumed: boolean;
	/** New text and selection. */
	change?: { text: string; start: number; end: number };
	/** A new selection on the same text. */
	select?: VimSelection;
	action?: 'undo' | 'redo';
	/** A `:` command for the app, such as `write` or `quit`. */
	command?: 'write' | 'quit';
}

export interface VimKey {
	key: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
}

export function createVimState(mode: VimMode = 'normal'): VimState {
	return {
		mode,
		pending: '',
		register: { text: '', linewise: false },
		anchor: 0,
		head: 0,
		commandLine: '',
		column: null,
		awaiting: null,
		recording: null,
		recorded: [],
		macros: {},
		lastMacro: null,
		lastChange: [],
		changeKeys: null,
		changeMade: false
	};
}

/** The label for a mode, as Vim shows it. */
export function vimModeLabel(vim: VimState) {
	switch (vim.mode) {
		case 'insert':
			return '-- INSERT --';
		case 'visual':
			return '-- VISUAL --';
		case 'visual-line':
			return '-- VISUAL LINE --';
		case 'command':
			return `:${vim.commandLine}`;
		default:
			return vim.pending ? vim.pending : 'NORMAL';
	}
}

/** The selection a mode shows: visual modes select whole characters or lines. */
export function vimSelection(vim: VimState, text: string, cursor: number): VimSelection {
	if (vim.mode === 'visual') {
		const start = Math.min(vim.anchor, cursor);
		const end = Math.max(vim.anchor, cursor);
		return { start, end: Math.min(text.length, end + 1) };
	}
	if (vim.mode === 'visual-line') {
		const start = lineStart(text, Math.min(vim.anchor, cursor));
		const end = lineEnd(text, Math.max(vim.anchor, cursor));
		return { start, end };
	}
	return { start: cursor, end: cursor };
}

// -----------------------------------------------------------------------------------------
// Text helpers

export function lineStart(text: string, at: number) {
	return text.lastIndexOf('\n', at - 1) + 1;
}

export function lineEnd(text: string, at: number) {
	const end = text.indexOf('\n', at);
	return end === -1 ? text.length : end;
}

/** The last place a normal-mode cursor may sit on a line: its last character. */
function lastColumn(text: string, at: number) {
	const start = lineStart(text, at);
	return Math.max(start, lineEnd(text, at) - 1);
}

function clampNormal(text: string, at: number) {
	const bounded = Math.max(0, Math.min(at, text.length));
	return Math.min(bounded, lastColumn(text, bounded));
}

function firstNonBlank(text: string, at: number) {
	let index = lineStart(text, at);
	const end = lineEnd(text, at);
	while (index < end && (text[index] === ' ' || text[index] === '\t')) index += 1;
	return index;
}

function lineCount(text: string) {
	return text.split('\n').length;
}

/** Where line `number` (from 1) starts. */
function lineStartOf(text: string, number: number) {
	let index = 0;
	for (let line = 1; line < number; line += 1) {
		const next = text.indexOf('\n', index);
		if (next === -1) break;
		index = next + 1;
	}
	return index;
}

type CharClass = 0 | 1 | 2;
function charClass(character: string | undefined): CharClass {
	if (character === undefined || /\s/.test(character)) return 0;
	return /[\p{L}\p{N}_]/u.test(character) ? 1 : 2;
}

function nextWordStart(text: string, at: number) {
	let index = at;
	const start = charClass(text[index]);
	if (start !== 0) while (index < text.length && charClass(text[index]) === start) index += 1;
	while (index < text.length && charClass(text[index]) === 0) {
		// An empty line is a word of its own.
		if (text[index] === '\n' && text[index + 1] === '\n' && index + 1 > at) return index + 1;
		index += 1;
	}
	return index;
}

function previousWordStart(text: string, at: number) {
	let index = at - 1;
	while (index > 0 && charClass(text[index]) === 0) index -= 1;
	const kind = charClass(text[index]);
	while (index > 0 && charClass(text[index - 1]) === kind && kind !== 0) index -= 1;
	return Math.max(0, index);
}

function wordEnd(text: string, at: number) {
	let index = at + 1;
	while (index < text.length && charClass(text[index]) === 0) index += 1;
	const kind = charClass(text[index]);
	while (index + 1 < text.length && charClass(text[index + 1]) === kind) index += 1;
	return Math.min(index, Math.max(0, text.length - 1));
}

// -----------------------------------------------------------------------------------------
// Motions

interface Motion {
	to: number;
	/** The character at `to` is part of the range (e, $). */
	inclusive?: boolean;
	/** The range is whole lines (j, k, gg, G). */
	linewise?: boolean;
}

function moveVertical(text: string, at: number, lines: number, column: number) {
	let start = lineStart(text, at);
	for (let step = 0; step < Math.abs(lines); step += 1) {
		if (lines > 0) {
			const end = lineEnd(text, start);
			if (end >= text.length) break;
			start = end + 1;
		} else {
			if (start === 0) break;
			start = lineStart(text, start - 1);
		}
	}
	return Math.min(start + column, lastColumn(text, start));
}

function motionFor(
	key: string,
	text: string,
	at: number,
	count: number,
	vim: VimState
): Motion | null {
	const column = vim.column ?? at - lineStart(text, at);
	switch (key) {
		case 'h':
			return { to: Math.max(lineStart(text, at), at - count) };
		case 'l':
			return { to: Math.min(lineEnd(text, at), at + count) };
		case 'j':
			return { to: moveVertical(text, at, count, column), linewise: true };
		case 'k':
			return { to: moveVertical(text, at, -count, column), linewise: true };
		case 'w': {
			let to = at;
			for (let step = 0; step < count; step += 1) to = nextWordStart(text, to);
			return { to };
		}
		case 'b': {
			let to = at;
			for (let step = 0; step < count; step += 1) to = previousWordStart(text, to);
			return { to };
		}
		case 'e': {
			let to = at;
			for (let step = 0; step < count; step += 1) to = wordEnd(text, to);
			return { to, inclusive: true };
		}
		case '0':
			return { to: lineStart(text, at) };
		case '^':
			return { to: firstNonBlank(text, at) };
		case '$': {
			const target = count > 1 ? moveVertical(text, at, count - 1, 0) : at;
			return { to: Math.max(lineStart(text, target), lineEnd(text, target) - 1), inclusive: true };
		}
		case 'gg':
			return { to: firstNonBlank(text, lineStartOf(text, count)), linewise: true };
		case 'G':
			return {
				to: firstNonBlank(text, lineStartOf(text, vim.pending ? count : lineCount(text))),
				linewise: true
			};
	}
	return null;
}

// -----------------------------------------------------------------------------------------
// Keys

const MOTION_KEYS = new Set(['h', 'l', 'j', 'k', 'w', 'b', 'e', '0', '^', '$', 'G']);

export function handleVimKey(
	vim: VimState,
	input: VimKey,
	text: string,
	selection: VimSelection
): VimResult {
	const { key } = input;
	const visual = vim.mode === 'visual' || vim.mode === 'visual-line';
	const cursor = visual ? vim.head : selection.start;
	const escape = key === 'Escape' || (input.ctrlKey && key === '[');

	if (vim.mode === 'insert') {
		if (!escape) return { vim, consumed: false };
		const at =
			selection.start > lineStart(text, selection.start) ? selection.start - 1 : selection.start;
		const to = clampNormal(text, at);
		return {
			vim: { ...vim, mode: 'normal', pending: '' },
			consumed: true,
			select: { start: to, end: to }
		};
	}

	if (vim.mode === 'command') return commandKey(vim, key, text, cursor);

	// Ctrl and Cmd chords belong to the app, apart from redo and Ctrl+[.
	if ((input.ctrlKey || input.metaKey) && !escape) {
		if (input.ctrlKey && key === 'r' && vim.mode === 'normal') {
			return { vim: { ...vim, pending: '' }, consumed: true, action: 'redo' };
		}
		return { vim, consumed: false };
	}
	// Arrows, Home, End and the like move the caret as usual.
	if (key.length > 1 && !escape && key !== 'Backspace' && key !== 'Enter') {
		return { vim, consumed: false };
	}

	if (escape) {
		const to = clampNormal(text, cursor);
		return {
			vim: { ...vim, mode: 'normal', pending: '' },
			consumed: true,
			select: { start: to, end: to }
		};
	}

	if (visual) return visualKey(vim, key, text, cursor);
	return normalKey(vim, key, text, cursor);
}

function parsePending(pending: string) {
	const match = /^(\d*)([dcy]?)(\d*)(g?)$/.exec(pending);
	if (!match) return null;
	const count = (Number(match[1]) || 1) * (Number(match[3]) || 1);
	return {
		count,
		counted: !!(match[1] || match[3]),
		operator: match[2] as '' | 'd' | 'c' | 'y',
		g: !!match[4]
	};
}

function normalKey(vim: VimState, key: string, text: string, cursor: number): VimResult {
	const done = (patch: Partial<VimState>, rest: Omit<VimResult, 'vim' | 'consumed'> = {}) => ({
		vim: { ...vim, pending: '', column: null, ...patch },
		consumed: true,
		...rest
	});
	const moveTo = (to: number, keepColumn = false) => {
		const at = clampNormal(text, to);
		return done(keepColumn ? { column: vim.column ?? cursor - lineStart(text, cursor) } : {}, {
			select: { start: at, end: at }
		});
	};
	const edit = (
		next: string,
		at: number,
		mode: VimMode = 'normal',
		patch: Partial<VimState> = {}
	) => {
		const to = mode === 'insert' ? at : clampNormal(next, at);
		return done({ mode, ...patch }, { change: { text: next, start: to, end: to } });
	};

	// `r` waits for the character to put in place.
	if (vim.pending.endsWith('r')) {
		const count = Number(vim.pending.slice(0, -1)) || 1;
		const end = lineEnd(text, cursor);
		if (key.length !== 1 || cursor + count > end) return done({});
		const next = text.slice(0, cursor) + key.repeat(count) + text.slice(cursor + count);
		return edit(next, cursor + count - 1);
	}

	const pending = parsePending(vim.pending);
	if (!pending) return done({});

	// Counts.
	if (/^\d$/.test(key) && (key !== '0' || /\d$/.test(vim.pending))) {
		return { vim: { ...vim, pending: vim.pending + key }, consumed: true };
	}

	const { count, counted, operator } = pending;
	const motionKey = pending.g ? (key === 'g' ? 'gg' : null) : key;
	if (pending.g && motionKey === null) return done({});

	if (key === 'g' && !pending.g) {
		return { vim: { ...vim, pending: vim.pending + 'g' }, consumed: true };
	}

	// Operators: d, c and y with a motion, or doubled for whole lines.
	if (operator) {
		if (key === operator) return lineOperator(vim, operator, text, cursor, count, done, edit);
		if (motionKey && (MOTION_KEYS.has(motionKey) || motionKey === 'gg')) {
			const motionCountVim = { ...vim, pending: counted ? '1' : '' };
			// cw changes to the end of the word, as in Vim.
			const effective = operator === 'c' && motionKey === 'w' && charClass(text[cursor]) !== 0;
			const motion = motionFor(effective ? 'e' : motionKey, text, cursor, count, motionCountVim);
			if (!motion) return done({});
			return applyOperator(vim, operator, text, cursor, motion, done, edit);
		}
		return done({});
	}

	if (motionKey && (MOTION_KEYS.has(motionKey) || motionKey === 'gg')) {
		const motion = motionFor(motionKey, text, cursor, count, {
			...vim,
			pending: counted ? '1' : ''
		});
		if (!motion) return done({});
		return moveTo(motion.to, motionKey === 'j' || motionKey === 'k');
	}

	const end = lineEnd(text, cursor);
	switch (key) {
		case 'd':
		case 'c':
		case 'y':
			return { vim: { ...vim, pending: vim.pending + key }, consumed: true };
		case 'i':
			return done({ mode: 'insert' }, { select: { start: cursor, end: cursor } });
		case 'a': {
			const at = Math.min(cursor + (cursor < end ? 1 : 0), end);
			return done({ mode: 'insert' }, { select: { start: at, end: at } });
		}
		case 'I': {
			const at = firstNonBlank(text, cursor);
			return done({ mode: 'insert' }, { select: { start: at, end: at } });
		}
		case 'A':
			return done({ mode: 'insert' }, { select: { start: end, end } });
		case 'o':
			return edit(text.slice(0, end) + '\n' + text.slice(end), end + 1, 'insert');
		case 'O': {
			const start = lineStart(text, cursor);
			return edit(text.slice(0, start) + '\n' + text.slice(start), start, 'insert');
		}
		case 'x': {
			if (cursor >= end) return done({});
			const to = Math.min(end, cursor + count);
			return edit(text.slice(0, cursor) + text.slice(to), cursor, 'normal', {
				register: { text: text.slice(cursor, to), linewise: false }
			});
		}
		case 'X': {
			const from = Math.max(lineStart(text, cursor), cursor - count);
			if (from === cursor) return done({});
			return edit(text.slice(0, from) + text.slice(cursor), from, 'normal', {
				register: { text: text.slice(from, cursor), linewise: false }
			});
		}
		case 'D':
		case 'C':
		case 'Y': {
			const operatorKey = key === 'D' ? 'd' : key === 'C' ? 'c' : 'y';
			if (key === 'Y') return lineOperator(vim, 'y', text, cursor, count, done, edit);
			return applyOperator(
				vim,
				operatorKey,
				text,
				cursor,
				{ to: Math.max(cursor, end - 1), inclusive: cursor < end },
				done,
				edit
			);
		}
		case 's': {
			const to = Math.min(end, cursor + count);
			return edit(text.slice(0, cursor) + text.slice(to), cursor, 'insert', {
				register: { text: text.slice(cursor, to), linewise: false }
			});
		}
		case 'r':
			return { vim: { ...vim, pending: vim.pending + 'r' }, consumed: true };
		case '~': {
			const to = Math.min(end, cursor + count);
			const swapped = [...text.slice(cursor, to)]
				.map((character) =>
					character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase()
				)
				.join('');
			return edit(text.slice(0, cursor) + swapped + text.slice(to), Math.min(to, end - 1));
		}
		case 'J': {
			let next = text;
			let at = cursor;
			for (let step = 0; step < Math.max(1, count - (counted ? 1 : 0)); step += 1) {
				const lineBreak = lineEnd(next, at);
				if (lineBreak >= next.length) break;
				let after = lineBreak + 1;
				while (next[after] === ' ' || next[after] === '\t') after += 1;
				const joiner = lineBreak === lineStart(next, lineBreak) || after >= next.length ? '' : ' ';
				next = next.slice(0, lineBreak) + joiner + next.slice(after);
				at = lineBreak;
			}
			return edit(next, at);
		}
		case 'p':
		case 'P':
			return put(vim, key === 'p', text, cursor, count, edit, done);
		case 'u':
			return done({}, { action: 'undo' });
		case 'v':
			return done(
				{ mode: 'visual', anchor: cursor, head: cursor },
				{ select: { start: cursor, end: Math.min(text.length, cursor + 1) } }
			);
		case 'V':
			return done(
				{ mode: 'visual-line', anchor: cursor, head: cursor },
				{ select: { start: lineStart(text, cursor), end: lineEnd(text, cursor) } }
			);
		case ':':
			return done({ mode: 'command', commandLine: '' });
		case 'Enter':
			return moveTo(firstNonBlank(text, moveVertical(text, cursor, count, 0)));
		case 'Backspace':
			return moveTo(Math.max(0, cursor - count));
	}
	// Any other key does nothing in normal mode, and types nothing.
	return done({});
}

type Done = (patch: Partial<VimState>, rest?: Omit<VimResult, 'vim' | 'consumed'>) => VimResult;
type Edit = (next: string, at: number, mode?: VimMode, patch?: Partial<VimState>) => VimResult;

/** dd, cc and yy: whole lines, `count` of them. */
function lineOperator(
	vim: VimState,
	operator: 'd' | 'c' | 'y',
	text: string,
	cursor: number,
	count: number,
	done: Done,
	edit: Edit
) {
	const start = lineStart(text, cursor);
	const last = moveVertical(text, cursor, count - 1, 0);
	const end = lineEnd(text, last);
	const lines = text.slice(start, end);
	const register = { text: lines, linewise: true };
	if (operator === 'y') return done({ register }, { select: { start: cursor, end: cursor } });
	if (operator === 'c') {
		const indent = text.slice(start, firstNonBlank(text, start));
		const next = text.slice(0, start) + indent + text.slice(end);
		return edit(next, start + indent.length, 'insert', { register });
	}
	// Deleting the last lines takes the line break before them instead of after.
	const from = end >= text.length && start > 0 ? start - 1 : start;
	const to = end >= text.length ? end : end + 1;
	const next = text.slice(0, from) + text.slice(to);
	return edit(
		next,
		firstNonBlank(next, Math.min(from === start ? start : lineStart(next, from), next.length)),
		'normal',
		{
			register
		}
	);
}

function applyOperator(
	vim: VimState,
	operator: 'd' | 'c' | 'y',
	text: string,
	cursor: number,
	motion: Motion,
	done: Done,
	edit: Edit
) {
	if (motion.linewise) {
		const lines = Math.abs(
			text.slice(Math.min(cursor, motion.to), Math.max(cursor, motion.to)).split('\n').length - 1
		);
		const top = Math.min(cursor, motion.to);
		return lineOperator(vim, operator, text, top, lines + 1, done, edit);
	}
	let from = Math.min(cursor, motion.to);
	let to = Math.max(cursor, motion.to) + (motion.inclusive ? 1 : 0);
	// A word motion that crosses into the next line stops at the line's end.
	if (!motion.inclusive && motion.to > cursor)
		to = Math.min(to, Math.max(lineEnd(text, cursor), cursor + 1));
	from = Math.max(0, from);
	to = Math.min(text.length, to);
	if (from === to) return done({});
	const register = { text: text.slice(from, to), linewise: false };
	if (operator === 'y') return done({ register }, { select: { start: from, end: from } });
	return edit(text.slice(0, from) + text.slice(to), from, operator === 'c' ? 'insert' : 'normal', {
		register
	});
}

function put(
	vim: VimState,
	after: boolean,
	text: string,
	cursor: number,
	count: number,
	edit: Edit,
	done: Done
) {
	const { register } = vim;
	if (!register.text) return done({});
	if (register.linewise) {
		const block = Array.from({ length: count }, () => register.text).join('\n');
		if (after) {
			const end = lineEnd(text, cursor);
			return edit(text.slice(0, end) + '\n' + block + text.slice(end), end + 1);
		}
		const start = lineStart(text, cursor);
		return edit(text.slice(0, start) + block + '\n' + text.slice(start), start);
	}
	const inserted = register.text.repeat(count);
	const at = after && cursor < lineEnd(text, cursor) ? cursor + 1 : cursor;
	return edit(text.slice(0, at) + inserted + text.slice(at), at + inserted.length - 1);
}

function visualKey(vim: VimState, key: string, text: string, cursor: number): VimResult {
	const selectionFor = (state: VimState, at: number) => vimSelection(state, text, at);
	const pending = parsePending(vim.pending);
	const count = pending?.count ?? 1;
	if (/^\d$/.test(key) && (key !== '0' || /\d$/.test(vim.pending))) {
		return { vim: { ...vim, pending: vim.pending + key }, consumed: true };
	}
	if (key === 'g' && !vim.pending.endsWith('g')) {
		return { vim: { ...vim, pending: vim.pending + 'g' }, consumed: true };
	}
	const motionKey = vim.pending.endsWith('g') ? (key === 'g' ? 'gg' : null) : key;
	if (motionKey && (MOTION_KEYS.has(motionKey) || motionKey === 'gg')) {
		const motion = motionFor(motionKey, text, cursor, count, {
			...vim,
			pending: pending?.counted ? '1' : ''
		});
		if (!motion) return { vim: { ...vim, pending: '' }, consumed: true };
		const at = clampNormal(text, motion.to);
		const next = { ...vim, pending: '', head: at };
		return { vim: next, consumed: true, select: selectionFor(next, at) };
	}
	const range = selectionFor(vim, cursor);
	const linewise = vim.mode === 'visual-line';
	const register = { text: text.slice(range.start, range.end), linewise };
	const normal = { ...vim, mode: 'normal' as VimMode, pending: '' };
	switch (key) {
		case 'v':
		case 'V': {
			const mode: VimMode = key === 'v' ? 'visual' : 'visual-line';
			if (vim.mode === mode) {
				return { vim: normal, consumed: true, select: { start: cursor, end: cursor } };
			}
			const next = { ...vim, mode, pending: '' };
			return { vim: next, consumed: true, select: selectionFor(next, cursor) };
		}
		case 'y':
			return {
				vim: { ...normal, register },
				consumed: true,
				select: { start: range.start, end: range.start }
			};
		case 'd':
		case 'x':
		case 'c':
		case 's': {
			let from = range.start;
			let to = range.end;
			if (linewise && key !== 'c' && key !== 's') {
				if (to < text.length) to += 1;
				else if (from > 0) from -= 1;
			}
			const next = text.slice(0, from) + text.slice(to);
			const insert = key === 'c' || key === 's';
			const at = insert
				? from
				: clampNormal(
						next,
						linewise
							? lineStart(next, Math.min(from + (from < range.start ? 1 : 0), next.length))
							: from
					);
			return {
				vim: { ...normal, mode: insert ? 'insert' : 'normal', register },
				consumed: true,
				change: { text: next, start: at, end: at }
			};
		}
		case ':':
			return { vim: { ...normal, mode: 'command', commandLine: '' }, consumed: true };
	}
	return { vim: { ...vim, pending: '' }, consumed: true };
}

function commandKey(vim: VimState, key: string, text: string, cursor: number): VimResult {
	const normal = { ...vim, mode: 'normal' as VimMode, commandLine: '', pending: '' };
	if (key === 'Escape') return { vim: normal, consumed: true };
	if (key === 'Backspace') {
		if (!vim.commandLine) return { vim: normal, consumed: true };
		return { vim: { ...vim, commandLine: vim.commandLine.slice(0, -1) }, consumed: true };
	}
	if (key === 'Enter') {
		const command = vim.commandLine.trim();
		if (/^\d+$/.test(command)) {
			const at = firstNonBlank(text, lineStartOf(text, Number(command)));
			return { vim: normal, consumed: true, select: { start: at, end: at } };
		}
		if (command === 'w' || command === 'write')
			return { vim: normal, consumed: true, command: 'write' };
		if (command === 'wq' || command === 'x')
			return { vim: normal, consumed: true, command: 'write' };
		if (command === 'q' || command === 'quit')
			return { vim: normal, consumed: true, command: 'quit' };
		return { vim: normal, consumed: true, select: { start: cursor, end: cursor } };
	}
	if (key.length === 1)
		return { vim: { ...vim, commandLine: vim.commandLine + key }, consumed: true };
	return { vim, consumed: true };
}
