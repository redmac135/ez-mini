/**
 * The page's lines in a balanced tree, so that finding a line by its number or by a text
 * offset, finding a line's number and start, and replacing a run of lines each cost about
 * log(lines) steps however long the page is. Every node keeps totals for its lines (characters,
 * words, paragraphs), so the counts under the page are read without going through its text.
 *
 * Lines are leaves' entries; leaves and branches point to their parents, which is how a line
 * finds its own number. Nothing here reads or writes the DOM.
 */

export interface TreeLine {
	text: string;
	/** Words on the line, and whether it is blank (only white space). */
	words: number;
	blank: boolean;
	/** The leaf that holds the line. Set by the tree. */
	leaf: Leaf<this> | null;
}

interface Totals {
	lines: number;
	/** Characters, counting one line break after every line. */
	length: number;
	words: number;
	/** Runs of non-blank lines: the paragraphs. */
	runs: number;
	firstFilled: boolean;
	lastFilled: boolean;
}

export interface Leaf<L> {
	kind: 'leaf';
	lines: L[];
	parent: Branch<L> | null;
	totals: Totals;
}

interface Branch<L> {
	kind: 'branch';
	children: Array<Node<L>>;
	parent: Branch<L> | null;
	totals: Totals;
}

type Node<L> = Leaf<L> | Branch<L>;

const LEAF_MAX = 64;
const LEAF_FILL = 48;
const BRANCH_MAX = 32;
const BRANCH_FILL = 24;

const EMPTY: Totals = {
	lines: 0,
	length: 0,
	words: 0,
	runs: 0,
	firstFilled: false,
	lastFilled: false
};

function add(left: Totals, right: Totals): Totals {
	if (left.lines === 0) return right;
	if (right.lines === 0) return left;
	return {
		lines: left.lines + right.lines,
		length: left.length + right.length,
		words: left.words + right.words,
		runs: left.runs + right.runs - (left.lastFilled && right.firstFilled ? 1 : 0),
		firstFilled: left.firstFilled,
		lastFilled: right.lastFilled
	};
}

function lineTotals(line: TreeLine): Totals {
	return {
		lines: 1,
		length: line.text.length + 1,
		words: line.words,
		runs: line.blank ? 0 : 1,
		firstFilled: !line.blank,
		lastFilled: !line.blank
	};
}

function leafTotals<L extends TreeLine>(leaf: Leaf<L>) {
	let totals = EMPTY;
	for (const line of leaf.lines) totals = add(totals, lineTotals(line));
	return totals;
}

function branchTotals<L>(branch: Branch<L>) {
	let totals = EMPTY;
	for (const child of branch.children) totals = add(totals, child.totals);
	return totals;
}

export class LineTree<L extends TreeLine> {
	private root: Node<L>;

	constructor(lines: L[]) {
		this.root = build(lines);
	}

	/** Lines in the page. */
	get count() {
		return this.root.totals.lines;
	}

	/** Characters in the page. */
	get length() {
		return Math.max(0, this.root.totals.length - 1);
	}

	get words() {
		return this.root.totals.words;
	}

	get paragraphs() {
		return this.root.totals.runs;
	}

	/** The line with this number, counting from 0. */
	get(index: number): L {
		if (index < 0 || index >= this.count) throw new RangeError(`No line ${index}`);
		let node = this.root;
		let rest = index;
		while (node.kind === 'branch') {
			let next: Node<L> | null = null;
			for (const child of node.children) {
				if (rest < child.totals.lines) {
					next = child;
					break;
				}
				rest -= child.totals.lines;
			}
			node = next!;
		}
		return node.lines[rest]!;
	}

	/** The line's number. */
	indexOf(line: L): number {
		const leaf = line.leaf!;
		let index = leaf.lines.indexOf(line);
		let node: Node<L> = leaf;
		for (let parent = node.parent; parent; node = parent, parent = parent.parent) {
			for (const child of parent.children) {
				if (child === node) break;
				index += child.totals.lines;
			}
		}
		return index;
	}

	/** Where the line starts in the page text. */
	startOf(line: L): number {
		const leaf = line.leaf!;
		let offset = 0;
		for (const other of leaf.lines) {
			if (other === line) break;
			offset += other.text.length + 1;
		}
		let node: Node<L> = leaf;
		for (let parent = node.parent; parent; node = parent, parent = parent.parent) {
			for (const child of parent.children) {
				if (child === node) break;
				offset += child.totals.length;
			}
		}
		return offset;
	}

	/** The line holding a text offset; an offset on a line break belongs to the line it ends. */
	at(offset: number): { line: L; index: number; start: number } {
		const target = Math.max(0, Math.min(offset, this.length));
		let node = this.root;
		let index = 0;
		let start = 0;
		while (node.kind === 'branch') {
			let next: Node<L> | null = null;
			for (const child of node.children) {
				if (target < start + child.totals.length || child === node.children.at(-1)) {
					next = child;
					break;
				}
				start += child.totals.length;
				index += child.totals.lines;
			}
			node = next!;
		}
		for (let position = 0; position < node.lines.length; position += 1) {
			const line = node.lines[position]!;
			if (target <= start + line.text.length || position === node.lines.length - 1) {
				return { line, index: index + position, start };
			}
			start += line.text.length + 1;
		}
		throw new Error('Line tree is empty.');
	}

	/** The line after this one, or null at the end. Constant time on average. */
	next(line: L): L | null {
		const leaf = line.leaf!;
		const position = leaf.lines.indexOf(line);
		if (position + 1 < leaf.lines.length) return leaf.lines[position + 1]!;
		const following = sideLeaf(leaf, 1);
		return following ? following.lines[0]! : null;
	}

	/** The line before this one, or null at the start. */
	previous(line: L): L | null {
		const leaf = line.leaf!;
		const position = leaf.lines.indexOf(line);
		if (position > 0) return leaf.lines[position - 1]!;
		const preceding = sideLeaf(leaf, -1);
		return preceding ? preceding.lines.at(-1)! : null;
	}

	/** Every line in order. Costs one step per line: for whole-page work only, such as export. */
	*all(): Generator<L> {
		yield* walk(this.root);
	}

	/**
	 * Replaces `removeCount` lines from `index` with `lines`. Only the leaves and branches on the
	 * path to the change are touched, whatever the length of the page.
	 */
	replace(index: number, removeCount: number, lines: L[]) {
		if (index < 0 || removeCount < 0 || index + removeCount > this.count) {
			throw new RangeError('Line range out of bounds.');
		}
		let remaining = removeCount;
		while (remaining > 0) {
			const { leaf, position } = this.leafAt(index);
			const taken = Math.min(remaining, leaf.lines.length - position);
			for (const line of leaf.lines.splice(position, taken)) line.leaf = null;
			remaining -= taken;
			if (leaf.lines.length === 0 && leaf !== this.root) this.detach(leaf);
			else this.refresh(leaf);
		}
		if (lines.length === 0) return;
		const { leaf, position } = this.leafAt(index);
		leaf.lines =
			lines.length < 1000
				? [...leaf.lines.slice(0, position), ...lines, ...leaf.lines.slice(position)]
				: leaf.lines.slice(0, position).concat(lines, leaf.lines.slice(position));
		for (const line of lines) line.leaf = leaf;
		if (leaf.lines.length <= LEAF_MAX) {
			this.refresh(leaf);
			return;
		}
		this.split(leaf);
	}

	/** Recounts a line's totals after its text changed in place. */
	changed(line: L) {
		this.refresh(line.leaf!);
	}

	/** The leaf holding line `index`, or the place to insert it when `index === count`. */
	private leafAt(index: number): { leaf: Leaf<L>; position: number } {
		let node = this.root;
		let rest = index;
		while (node.kind === 'branch') {
			let next: Node<L> | null = null;
			for (const child of node.children) {
				if (rest < child.totals.lines || child === node.children.at(-1)) {
					next = child;
					break;
				}
				rest -= child.totals.lines;
			}
			node = next!;
		}
		return { leaf: node, position: Math.min(rest, node.lines.length) };
	}

	private refresh(node: Node<L> | null) {
		for (let current = node; current; current = current.parent) {
			current.totals = current.kind === 'leaf' ? leafTotals(current) : branchTotals(current);
		}
	}

	private detach(node: Node<L>) {
		const parent = node.parent!;
		parent.children.splice(parent.children.indexOf(node), 1);
		node.parent = null;
		if (parent.children.length === 0) {
			if (parent === this.root) this.root = emptyLeaf();
			else this.detach(parent);
			return;
		}
		this.refresh(parent);
		// A root left with one child is replaced by it, so the tree does not grow tall.
		while (this.root.kind === 'branch' && this.root.children.length === 1) {
			this.root = this.root.children[0]!;
			this.root.parent = null;
		}
	}

	/** Splits an overfull leaf into leaves of `LEAF_FILL` lines, splitting branches as needed. */
	private split(leaf: Leaf<L>) {
		const pieces: Array<Leaf<L>> = [];
		for (let start = 0; start < leaf.lines.length; start += LEAF_FILL) {
			const piece: Leaf<L> = {
				kind: 'leaf',
				lines: leaf.lines.slice(start, start + LEAF_FILL),
				parent: null,
				totals: EMPTY
			};
			for (const line of piece.lines) line.leaf = piece;
			piece.totals = leafTotals(piece);
			pieces.push(piece);
		}
		this.replaceNode(leaf, pieces);
	}

	private replaceNode(node: Node<L>, replacements: Array<Node<L>>) {
		const parent = node.parent;
		if (!parent) {
			this.root = groupUp(replacements);
			return;
		}
		const position = parent.children.indexOf(node);
		parent.children =
			replacements.length < 1000
				? [
						...parent.children.slice(0, position),
						...replacements,
						...parent.children.slice(position + 1)
					]
				: parent.children
						.slice(0, position)
						.concat(replacements, parent.children.slice(position + 1));
		for (const child of replacements) child.parent = parent;
		if (parent.children.length <= BRANCH_MAX) {
			this.refresh(parent);
			return;
		}
		const pieces: Array<Branch<L>> = [];
		for (let start = 0; start < parent.children.length; start += BRANCH_FILL) {
			pieces.push(branchOf(parent.children.slice(start, start + BRANCH_FILL)));
		}
		this.replaceNode(parent, pieces);
	}
}

function emptyLeaf<L>(): Leaf<L> {
	return { kind: 'leaf', lines: [], parent: null, totals: EMPTY };
}

function branchOf<L>(children: Array<Node<L>>): Branch<L> {
	const branch: Branch<L> = { kind: 'branch', children, parent: null, totals: EMPTY };
	for (const child of children) child.parent = branch;
	branch.totals = branchTotals(branch);
	return branch;
}

/** Stacks nodes under branches until one root holds them all. */
function groupUp<L>(nodes: Array<Node<L>>): Node<L> {
	let level = nodes;
	while (level.length > 1) {
		const next: Array<Node<L>> = [];
		for (let start = 0; start < level.length; start += BRANCH_FILL) {
			next.push(branchOf(level.slice(start, start + BRANCH_FILL)));
		}
		level = next;
	}
	const root = level[0] ?? emptyLeaf<L>();
	root.parent = null;
	return root;
}

function build<L extends TreeLine>(lines: L[]): Node<L> {
	const leaves: Array<Node<L>> = [];
	for (let start = 0; start < lines.length; start += LEAF_FILL) {
		const leaf: Leaf<L> = {
			kind: 'leaf',
			lines: lines.slice(start, start + LEAF_FILL),
			parent: null,
			totals: EMPTY
		};
		for (const line of leaf.lines) line.leaf = leaf;
		leaf.totals = leafTotals(leaf);
		leaves.push(leaf);
	}
	return groupUp(leaves);
}

/** The next or previous leaf. Only the root can be an empty leaf, so a found leaf has lines. */
function sideLeaf<L>(leaf: Leaf<L>, step: 1 | -1): Leaf<L> | null {
	let node: Node<L> = leaf;
	while (node.parent) {
		const parent: Branch<L> = node.parent;
		const position = parent.children.indexOf(node) + step;
		if (position >= 0 && position < parent.children.length) {
			let down: Node<L> = parent.children[position]!;
			while (down.kind === 'branch') down = step === 1 ? down.children[0]! : down.children.at(-1)!;
			return down;
		}
		node = parent;
	}
	return null;
}

function* walk<L>(node: Node<L>): Generator<L> {
	if (node.kind === 'leaf') yield* node.lines;
	else for (const child of node.children) yield* walk(child);
}
