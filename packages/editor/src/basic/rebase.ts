/** One replaced range, in offsets of the text it was made on. */
interface Change {
	start: number;
	end: number;
	insert: string;
}

export interface Rebase {
	text: string;
	/** Where an offset in `local` is found in `text`. */
	mapOffset: (offset: number) => number;
}

// Beyond this many pairs of lines or words, a changed block counts as one replacement.
const MAX_COMPARISONS = 4_000_000;

/**
 * Replays the edit from `base` to `local` onto `remote`, for text that changed in two places
 * at once. Where both rewrote the same words, both versions are kept.
 *
 * `original` is the text before our edit began, when `base` already holds part of it: the
 * whole of that edit then stays ours, even if `remote` lost the part it had seen.
 */
export function rebaseText(base: string, local: string, remote: string, original = base): Rebase {
	if (remote === local) return { text: local, mapOffset: (offset) => offset };

	const ours = changedSpan(original, base, local);
	const theirs = diffText(base, remote);
	const start = mapPosition(theirs, ours.start, 'after');
	const end = Math.max(start, mapPosition(theirs, ours.end, 'before'));
	// Their text from inside the range we replaced.
	const kept = theirs
		.filter(
			(change) =>
				(change.start > ours.start || (change.start === ours.start && change.end > change.start)) &&
				change.start < ours.end
		)
		.map((change) => change.insert)
		.join('');
	const text = remote.slice(0, start) + ours.insert + kept + remote.slice(end);
	const oursEnd = ours.start + ours.insert.length;

	return {
		text,
		mapOffset(offset) {
			if (offset < ours.start) return mapPosition(theirs, offset, 'before');
			if (offset <= oursEnd) return start + offset - ours.start;
			const inBase = offset - ours.insert.length + (ours.end - ours.start);
			const afterOurs = Math.max(0, mapPosition(theirs, inBase, 'before') - end);
			return start + ours.insert.length + kept.length + afterOurs;
		}
	};
}

/** Maps a base offset through `changes`; `side` picks which side of an insertion at it. */
function mapPosition(changes: Change[], position: number, side: 'before' | 'after') {
	let shift = 0;
	for (const change of changes) {
		if (position < change.start) break;
		if (position === change.start && (change.end > change.start || side === 'before')) break;
		if (position < change.end) return change.start + shift + change.insert.length;
		shift += change.insert.length - (change.end - change.start);
	}
	return position + shift;
}

/** The one range of `base` outside which `original`, `base` and `local` all agree. */
function changedSpan(original: string, base: string, local: string): Change {
	const max = Math.min(original.length, base.length, local.length);
	let prefix = 0;
	while (prefix < max && base[prefix] === local[prefix] && base[prefix] === original[prefix]) {
		prefix += 1;
	}
	let suffix = 0;
	while (
		suffix < max - prefix &&
		base[base.length - 1 - suffix] === local[local.length - 1 - suffix] &&
		base[base.length - 1 - suffix] === original[original.length - 1 - suffix]
	) {
		suffix += 1;
	}
	// Never split a surrogate pair.
	if (prefix > 0 && /[\uD800-\uDBFF]/.test(base[prefix - 1])) prefix -= 1;
	if (suffix > 0 && /[\uDC00-\uDFFF]/.test(base[base.length - suffix])) suffix -= 1;
	return {
		start: prefix,
		end: base.length - suffix,
		insert: local.slice(prefix, local.length - suffix)
	};
}

/**
 * The changes from `from` to `to`: changed lines first, then the words within them, so
 * edits on neighbouring lines stay separate.
 */
function diffText(from: string, to: string): Change[] {
	const lines = (text: string) => text.split(/(?<=\n)/);
	const words = (text: string) => text.match(/\n|[^\S\n]+|[\p{L}\p{N}_]+|[\s\S]/gu) ?? [];
	return diffPieces(lines(from), lines(to), 0)
		.flatMap((block) =>
			diffPieces(words(from.slice(block.start, block.end)), words(block.insert), block.start)
		)
		.map((change) => trimChange(from, change));
}

/** The runs of pieces that differ, with offsets counted in characters from `offset`. */
function diffPieces(a: string[], b: string[], offset: number): Change[] {
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	) {
		tail += 1;
	}
	const before = a.slice(head, a.length - tail);
	const after = b.slice(head, b.length - tail);
	offset += a.slice(0, head).join('').length;

	if (before.length * after.length > MAX_COMPARISONS) {
		return [{ start: offset, end: offset + before.join('').length, insert: after.join('') }];
	}

	// common[i][j] is how many pieces before[i..] and after[j..] still share.
	const common = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
	for (let i = before.length - 1; i >= 0; i--) {
		for (let j = after.length - 1; j >= 0; j--) {
			common[i][j] =
				before[i] === after[j]
					? common[i + 1][j + 1] + 1
					: Math.max(common[i + 1][j], common[i][j + 1]);
		}
	}

	const changes: Change[] = [];
	let open: Change | null = null;
	let i = 0;
	let j = 0;
	while (i < before.length || j < after.length) {
		if (i < before.length && j < after.length && before[i] === after[j]) {
			if (open) changes.push(open);
			open = null;
			offset += before[i].length;
			i += 1;
			j += 1;
			continue;
		}
		open ??= { start: offset, end: offset, insert: '' };
		if (j >= after.length || (i < before.length && common[i + 1][j] >= common[i][j + 1])) {
			offset += before[i].length;
			open.end = offset;
			i += 1;
		} else {
			open.insert += after[j];
			j += 1;
		}
	}
	if (open) changes.push(open);
	return changes;
}

/** Drops the characters a change leaves as they were, without splitting a surrogate pair. */
function trimChange(text: string, change: Change): Change {
	const removed = text.slice(change.start, change.end);
	const { insert } = change;
	const max = Math.min(removed.length, insert.length);
	let prefix = 0;
	while (prefix < max && removed[prefix] === insert[prefix]) prefix += 1;
	if (prefix > 0 && /[\uD800-\uDBFF]/.test(removed[prefix - 1])) prefix -= 1;
	let suffix = 0;
	while (
		suffix < max - prefix &&
		removed[removed.length - 1 - suffix] === insert[insert.length - 1 - suffix]
	) {
		suffix += 1;
	}
	if (suffix > 0 && /[\uDC00-\uDFFF]/.test(removed[removed.length - suffix])) suffix -= 1;
	return {
		start: change.start + prefix,
		end: change.end - suffix,
		insert: insert.slice(prefix, insert.length - suffix)
	};
}
