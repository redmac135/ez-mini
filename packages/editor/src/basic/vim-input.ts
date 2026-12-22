/**
 * Vim's keys as the editor sends them (issue #53). This wraps the engine in vim.ts with what
 * spans several commands: macros (`q` to record, `@` to play, `@@` to play the last one
 * again), `.` to repeat the last change, and the computer's clipboard as the register.
 *
 * What is typed in insert mode reaches here too, unconsumed, so a macro or `.` replays the
 * text typed after `i`, `c` or `o` as well as the command.
 */

import {
	handleVimKey,
	vimModeLabel,
	vimSelection,
	type VimKey,
	type VimResult,
	type VimSelection,
	type VimState
} from './vim.ts';

/** The most keys one replay may press, and macros it may nest, so one that plays itself stops. */
const MAX_REPLAY_KEYS = 20_000;
const MAX_REPLAY_DEPTH = 50;

/** A register name for `q` and `@`. */
const REGISTER = /^[a-z0-9]$/i;

interface Budget {
	left: number;
	depth: number;
}

/** Handles one key in Vim mode, macros and `.` included. */
export function handleVimInput(
	vim: VimState,
	input: VimKey,
	text: string,
	selection: VimSelection
): VimResult {
	return step(vim, plainKey(input), text, selection, null);
}

/** What the corner shows for Vim: the mode, a count or register being typed, and a recording. */
export function vimStatusLabel(vim: VimState) {
	let label = vimModeLabel(vim);
	if (vim.awaiting) {
		const count = vim.awaiting.count > 1 ? String(vim.awaiting.count) : '';
		label = vim.awaiting.kind === 'q' ? 'q' : `${count}@`;
	}
	return vim.recording ? `${label} recording @${vim.recording}` : label;
}

/**
 * The register as it should be after the clipboard was read, before a paste. Text copied
 * from another app replaces the register; a line copied from here stays a whole line.
 */
export function registerFromClipboard(vim: VimState, clipboard: string | null): VimState {
	if (!clipboard) return vim;
	const normalized = clipboard.replace(/\r\n?/g, '\n');
	if (normalized === clipboardText(vim.register)) return vim;
	const linewise = normalized.endsWith('\n');
	return {
		...vim,
		register: { text: linewise ? normalized.slice(0, -1) : normalized, linewise }
	};
}

/** The text a register puts on the clipboard: a whole line ends with a line break. */
export function clipboardText(register: VimState['register']) {
	return register.linewise ? `${register.text}\n` : register.text;
}

function plainKey(input: VimKey): VimKey {
	return {
		key: input.key,
		ctrlKey: input.ctrlKey || undefined,
		metaKey: input.metaKey || undefined,
		altKey: input.altKey || undefined
	};
}

function countPrefix(vim: VimState) {
	return /^\d*$/.test(vim.pending) && !vim.pending.startsWith('0');
}

/**
 * One key. `budget` is null for a key the person pressed; a replay passes its budget, and
 * its keys are neither recorded nor taken as a change for `.`.
 */
function step(
	vim: VimState,
	key: VimKey,
	text: string,
	selection: VimSelection,
	budget: Budget | null
): VimResult {
	const live = budget === null;
	const chord = key.ctrlKey || key.metaKey || key.altKey;

	// A register name after `q` or `@`.
	if (vim.awaiting) {
		const { kind, count } = vim.awaiting;
		const cleared: VimState = { ...vim, awaiting: null, pending: '' };
		if (kind === 'q') {
			if (!live || chord || !REGISTER.test(key.key)) return { vim: cleared, consumed: true };
			return { vim: { ...cleared, recording: key.key, recorded: [] }, consumed: true };
		}
		const register = key.key === '@' ? vim.lastMacro : REGISTER.test(key.key) ? key.key : null;
		const keys = register && !chord ? vim.macros[register] : undefined;
		const recorded = record(cleared, key, live);
		if (!keys?.length) return { vim: recorded, consumed: true };
		return replay({ ...recorded, lastMacro: register }, keys, count, text, selection, budget);
	}

	if (vim.mode === 'normal' && countPrefix(vim) && !chord && ['q', '@', '.'].includes(key.key)) {
		return special({ ...vim, changeKeys: null, changeMade: false }, key, text, selection, budget);
	}

	// Everything else is the engine's.
	const capturing = live && (vim.changeKeys !== null || startsChange(vim));
	const before = capturing
		? {
				...vim,
				changeKeys: vim.changeKeys ?? [],
				changeMade: vim.changeKeys ? vim.changeMade : false
			}
		: vim;
	const result = handleVimKey(before, key, text, selection);
	let next = record(result.vim, key, live);
	if (capturing) next = trackChange(next, key, text, result);
	return { ...result, vim: next };
}

/** `q`, `@` and `.` in normal mode, after any count. */
function special(
	vim: VimState,
	key: VimKey,
	text: string,
	selection: VimSelection,
	budget: Budget | null
): VimResult {
	const live = budget === null;
	const counted = vim.pending !== '';
	const count = Number(vim.pending) || 1;
	if (key.key === 'q') {
		// Recording only follows keys pressed by hand, never a replay's.
		if (!live) return { vim: { ...vim, pending: '' }, consumed: true };
		if (vim.recording) {
			// The `q` that stops recording is not part of the macro.
			const macros = { ...vim.macros, [vim.recording]: vim.recorded };
			return {
				vim: { ...vim, pending: '', recording: null, recorded: [], macros },
				consumed: true
			};
		}
		return { vim: { ...vim, pending: '', awaiting: { kind: 'q', count } }, consumed: true };
	}
	if (key.key === '@') {
		return {
			vim: record({ ...vim, pending: '', awaiting: { kind: '@', count } }, key, live),
			consumed: true
		};
	}
	const recorded = record({ ...vim, pending: '' }, key, live);
	if (!vim.lastChange.length) return { vim: recorded, consumed: true };
	// A count for `.` replaces the count the change was made with, as in Vim.
	const keys = counted
		? [...[...String(count)].map((digit) => ({ key: digit })), ...withoutCount(vim.lastChange)]
		: vim.lastChange;
	return replay(recorded, keys, 1, text, selection, budget);
}

function withoutCount(keys: VimKey[]) {
	if (!/^[1-9]$/.test(keys[0]?.key ?? '')) return keys;
	let index = 1;
	while (index < keys.length && /^\d$/.test(keys[index]!.key)) index += 1;
	return keys.slice(index);
}

/** A change starts from normal mode with nothing typed yet. */
function startsChange(vim: VimState) {
	return vim.mode === 'normal' && vim.pending === '';
}

function trackChange(vim: VimState, key: VimKey, text: string, result: VimResult): VimState {
	if (vim.mode === 'command') return { ...vim, changeKeys: null, changeMade: false };
	const keys = [...(vim.changeKeys ?? []), key];
	const changed =
		vim.changeMade ||
		vim.mode === 'insert' ||
		(result.change !== undefined && result.change.text !== text);
	if (vim.mode === 'normal' && vim.pending === '') {
		// The command is finished. Undo, redo and moves are not changes.
		const lastChange = changed && !result.action ? keys : vim.lastChange;
		return { ...vim, lastChange, changeKeys: null, changeMade: false };
	}
	return { ...vim, changeKeys: keys, changeMade: changed };
}

function record(vim: VimState, key: VimKey, live: boolean): VimState {
	if (!live || !vim.recording) return vim;
	return { ...vim, recorded: [...vim.recorded, key] };
}

/**
 * Presses `keys` `times` times on a copy of the text, typing what insert mode leaves to the
 * browser, and returns the whole result as one change.
 */
function replay(
	vim: VimState,
	keys: VimKey[],
	times: number,
	text: string,
	selection: VimSelection,
	outer: Budget | null
): VimResult {
	const budget = outer ?? { left: MAX_REPLAY_KEYS, depth: 0 };
	let state = vim;
	let current = text;
	let range = selection;
	budget.depth += 1;
	if (budget.depth > MAX_REPLAY_DEPTH) budget.left = 0;
	outerLoop: for (let round = 0; round < Math.max(1, times); round += 1) {
		for (const key of keys) {
			if (budget.left <= 0) break outerLoop;
			budget.left -= 1;
			const result = step(state, key, current, range, budget);
			if (result.change) {
				current = result.change.text;
				range = { start: result.change.start, end: result.change.end };
			} else if (result.select) {
				range = result.select;
			}
			if (!result.consumed && result.vim.mode === 'insert') {
				const typed = typeInto(current, range, key);
				current = typed.text;
				range = typed.range;
			}
			state = result.vim;
		}
	}
	budget.depth -= 1;
	// A replay changes nothing about recording or `.`; those belong to the keys pressed.
	const finished: VimState = {
		...state,
		awaiting: null,
		recording: vim.recording,
		recorded: vim.recorded,
		lastMacro: vim.lastMacro,
		lastChange: vim.lastChange,
		changeKeys: null,
		changeMade: false
	};
	const visual = finished.mode === 'visual' || finished.mode === 'visual-line';
	const shown = visual ? vimSelection(finished, current, finished.head) : range;
	if (current !== text) {
		return { vim: finished, consumed: true, change: { text: current, ...shown } };
	}
	return { vim: finished, consumed: true, select: shown };
}

/** What a key types in insert mode, as the browser would. */
function typeInto(text: string, range: VimSelection, key: VimKey) {
	if (key.ctrlKey || key.metaKey) return { text, range };
	let inserted: string | null = null;
	if (key.key === 'Enter') inserted = '\n';
	else if (key.key === 'Tab') inserted = '\t';
	else if ([...key.key].length === 1) inserted = key.key;
	if (inserted !== null) {
		const next = text.slice(0, range.start) + inserted + text.slice(range.end);
		const at = range.start + inserted.length;
		return { text: next, range: { start: at, end: at } };
	}
	if (key.key === 'Backspace') {
		const from = range.start === range.end ? Math.max(0, range.start - 1) : range.start;
		const next = text.slice(0, from) + text.slice(range.end);
		return { text: next, range: { start: from, end: from } };
	}
	return { text, range };
}
