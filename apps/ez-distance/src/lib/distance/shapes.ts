/** Group outlines, and everything the map draws, as plain values. */
import { communities } from './layout.ts';
import type { GroupStyle, Network, Point, Positions } from './types.ts';

type Pt = [number, number];
export interface Shape {
	d: string;
	top: number;
	topX: number;
}

function convexHull(points: Pt[]): Pt[] {
	const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	if (p.length < 3) return p;
	const cross = (o: Pt, a: Pt, b: Pt) =>
		(a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	const lower: Pt[] = [];
	const upper: Pt[] = [];
	for (const pt of p) {
		while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, pt) <= 0) lower.pop();
		lower.push(pt);
	}
	for (let i = p.length - 1; i >= 0; i--) {
		const pt = p[i]!;
		while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, pt) <= 0) upper.pop();
		upper.push(pt);
	}
	upper.pop();
	lower.pop();
	return lower.concat(upper);
}

const fmt = (pts: Pt[]) => `M${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}Z`;

/** A padded convex hull with straight sides. */
export function hullShape(members: Point[], pad = 34): Shape | null {
	if (!members.length) return null;
	const pts: Pt[] = [];
	for (const q of members) {
		for (let s = 0; s < 8; s++) {
			const a = (s * Math.PI) / 4 + Math.PI / 8;
			pts.push([q.x + Math.cos(a) * pad, q.y + Math.sin(a) * pad]);
		}
	}
	const hull = convexHull(pts);
	const top = hull.reduce((a, b) => (b[1] < a[1] ? b : a));
	return { d: fmt(hull), top: top[1], topX: top[0] };
}

function insidePolygon(x: number, y: number, pts: Pt[]) {
	let inside = false;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const [xi, yi] = pts[i]!;
		const [xj, yj] = pts[j]!;
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/**
 * The group's outline. Straight sides when nobody else is inside them; when an outsider would be,
 * the outline bends around them instead, so it never looks like they belong.
 */
export function outlineShape(members: Point[], others: Point[], pad = 34): Shape | null {
	if (!members.length) return null;
	const hull = hullShape(members, pad + 10);
	if (!hull) return null;
	const corners = hull.d
		.slice(1, -1)
		.split('L')
		.map((pair) => pair.split(',').map(Number) as Pt);
	const covered = others.some((q) => insidePolygon(q.x, q.y, corners));
	return covered ? bubbleShape(members, others) : hullShape(members, pad);
}

function segmentDistance(px: number, py: number, a: Point, b: Point) {
	const vx = b.x - a.x;
	const vy = b.y - a.y;
	const l = vx * vx + vy * vy;
	const t = l ? Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / l)) : 0;
	return Math.hypot(px - a.x - t * vx, py - a.y - t * vy);
}

/**
 * A bubble that bends around outsiders: members and a spanning tree between them add to a field,
 * other people subtract, and marching squares trace where it crosses a threshold.
 */
export function bubbleShape(
	members: Point[],
	others: Point[],
	radius = 46,
	cell = 7
): Shape | null {
	if (!members.length) return null;
	const tree: Array<[number, number]> = [];
	const inTree = [0];
	const rest = members.map((_, i) => i).slice(1);
	while (rest.length) {
		let best: { a: number; b: number; d: number } | null = null;
		for (const a of inTree) {
			for (const b of rest) {
				const d = Math.hypot(members[a]!.x - members[b]!.x, members[a]!.y - members[b]!.y);
				if (!best || d < best.d) best = { a, b, d };
			}
		}
		tree.push([best!.a, best!.b]);
		inTree.push(best!.b);
		rest.splice(rest.indexOf(best!.b), 1);
	}
	let minX = Math.min(...members.map((p) => p.x)) - radius * 1.6;
	let minY = Math.min(...members.map((p) => p.y)) - radius * 1.6;
	const maxX = Math.max(...members.map((p) => p.x)) + radius * 1.6;
	const maxY = Math.max(...members.map((p) => p.y)) + radius * 1.6;
	minX = Math.floor(minX);
	minY = Math.floor(minY);
	const nx = Math.ceil((maxX - minX) / cell) + 1;
	const ny = Math.ceil((maxY - minY) / cell) + 1;
	const near = others.filter(
		(q) => q.x > minX - radius && q.x < maxX + radius && q.y > minY - radius && q.y < maxY + radius
	);
	const field = new Float64Array(nx * ny);
	const falloff = (d: number) => (d < 1 ? (1 - d * d) ** 2 : 0);
	for (let j = 0; j < ny; j++) {
		for (let i = 0; i < nx; i++) {
			const x = minX + i * cell;
			const y = minY + j * cell;
			let v = 0;
			for (const q of members) v += falloff(Math.hypot(x - q.x, y - q.y) / radius);
			for (const [a, b] of tree) {
				v += 0.75 * falloff(segmentDistance(x, y, members[a]!, members[b]!) / (radius * 0.55));
			}
			for (const q of near) v -= 1.4 * falloff(Math.hypot(x - q.x, y - q.y) / (radius * 0.62));
			field[j * nx + i] = v;
		}
	}
	const threshold = 0.5;
	const val = (i: number, j: number) => field[j * nx + i]!;
	const point = (edge: string): Pt => {
		const [kind, si, sj] = edge.split(':');
		const i = Number(si);
		const j = Number(sj);
		const [i1, j1] = kind === 'h' ? [i + 1, j] : [i, j + 1];
		const a = val(i, j);
		const b = val(i1, j1);
		const f = (threshold - a) / (b - a);
		return [minX + (i + (i1 - i) * f) * cell, minY + (j + (j1 - j) * f) * cell];
	};
	const links = new Map<string, string[]>();
	const join = (a: string, b: string) => {
		links.set(a, [...(links.get(a) ?? []), b]);
		links.set(b, [...(links.get(b) ?? []), a]);
	};
	for (let j = 0; j < ny - 1; j++) {
		for (let i = 0; i < nx - 1; i++) {
			const code =
				(val(i, j) > threshold ? 8 : 0) |
				(val(i + 1, j) > threshold ? 4 : 0) |
				(val(i + 1, j + 1) > threshold ? 2 : 0) |
				(val(i, j + 1) > threshold ? 1 : 0);
			if (code === 0 || code === 15) continue;
			const T = `h:${i}:${j}`;
			const B = `h:${i}:${j + 1}`;
			const L = `v:${i}:${j}`;
			const R = `v:${i + 1}:${j}`;
			const centre =
				(val(i, j) + val(i + 1, j) + val(i + 1, j + 1) + val(i, j + 1)) / 4 > threshold;
			if (code === 1 || code === 14) join(L, B);
			else if (code === 2 || code === 13) join(B, R);
			else if (code === 3 || code === 12) join(L, R);
			else if (code === 4 || code === 11) join(T, R);
			else if (code === 6 || code === 9) join(T, B);
			else if (code === 7 || code === 8) join(L, T);
			else if (code === 5) {
				if (centre) {
					join(L, T);
					join(B, R);
				} else {
					join(L, B);
					join(T, R);
				}
			} else if (code === 10) {
				if (centre) {
					join(T, R);
					join(L, B);
				} else {
					join(L, T);
					join(B, R);
				}
			}
		}
	}
	const seen = new Set<string>();
	const loops: Pt[][] = [];
	for (const start of links.keys()) {
		if (seen.has(start)) continue;
		const loop: Pt[] = [];
		let current: string | undefined = start;
		let previous: string | null = null;
		while (current && !seen.has(current)) {
			seen.add(current);
			loop.push(point(current));
			const next: string[] = links.get(current)!;
			let step: string | undefined = next[0] === previous ? next[1] : next[0];
			if (next.length > 2) step = next.find((edge) => !seen.has(edge));
			previous = current;
			current = step;
		}
		if (loop.length > 3) loops.push(loop);
	}
	if (!loops.length) return null;
	let top = Infinity;
	let topX = 0;
	for (const loop of loops) {
		for (const [x, y] of loop) {
			if (y < top) {
				top = y;
				topX = x;
			}
		}
	}
	return { d: loops.map(fmt).join(''), top, topX };
}

/** Roughly how much room a group's name takes on the map (12px mono, slight letter spacing). */
export function groupLabelBox(name: string) {
	return { w: name.length * 7.7 + 10, h: 15 };
}

/** Moves group names up, one line at a time, until no two sit on top of each other. */
function placeLabels(shapes: SceneShape[]) {
	const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
	const order = [...shapes].sort((a, b) => b.labelY - a.labelY || a.labelX - b.labelX);
	for (const shape of order) {
		const { w, h } = groupLabelBox(shape.name);
		const hits = (y: number) =>
			placed.some(
				(box) =>
					Math.abs(box.x - shape.labelX) < (box.w + w) / 2 && Math.abs(box.y - y) < (box.h + h) / 2
			);
		let y = shape.labelY;
		for (let guard = 0; guard < 50 && hits(y); guard++) y -= h;
		shape.labelY = y;
		placed.push({ x: shape.labelX, y, w, h });
	}
}

const EDGE = {
	'-1': { w: 1, o: 0.55, dash: '1.5 4' },
	1: { w: 0.7, o: 0.3, dash: '' },
	2: { w: 1, o: 0.46, dash: '' },
	3: { w: 1.6, o: 0.66, dash: '' },
	4: { w: 2.4, o: 0.9, dash: '' }
} as const;

export interface SceneEdge {
	key: string;
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	width: number;
	opacity: number;
	dash: string;
}
export interface SceneShape {
	id: string;
	name: string;
	d: string;
	labelX: number;
	labelY: number;
	dim: boolean;
	focused: boolean;
}
export interface SceneNode {
	id: string;
	name: string;
	x: number;
	y: number;
	r: number;
	leader: boolean;
	dim: boolean;
}
export interface SceneSuggestion {
	key: string;
	d: string;
	labelX: number;
	labelY: number;
	members: string[];
}

export interface SceneOptions {
	focus?: string | null;
	focusGroup?: string | null;
	groupStyle?: GroupStyle;
	suggest?: boolean;
}

export function buildScene(net: Network, pos: Positions, options: SceneOptions = {}) {
	const focus = options.focus ?? null;
	const focusGroup = options.focusGroup ?? null;
	const near = new Set<string>();
	if (focus) {
		near.add(focus);
		for (const tie of net.ties) {
			if (tie.a === focus) near.add(tie.b);
			if (tie.b === focus) near.add(tie.a);
		}
	}
	const groupMembers = focusGroup
		? new Set(net.groups.find((group) => group.id === focusGroup)?.members ?? [])
		: null;
	const lit = (id: string) => (focus ? near.has(id) : groupMembers ? groupMembers.has(id) : true);
	const leaders = new Set(net.groups.flatMap((group) => group.leaders));
	const strength = new Map<string, number>();
	for (const tie of net.ties) {
		if (tie.k <= 0) continue;
		strength.set(tie.a, (strength.get(tie.a) ?? 0) + tie.k);
		strength.set(tie.b, (strength.get(tie.b) ?? 0) + tie.k);
	}

	const edges: SceneEdge[] = [];
	net.ties.forEach((tie) => {
		const a = pos[tie.a];
		const b = pos[tie.b];
		if (!a || !b) return;
		const style = EDGE[tie.k];
		const on = focus
			? tie.a === focus || tie.b === focus
			: groupMembers
				? groupMembers.has(tie.a) && groupMembers.has(tie.b)
				: true;
		edges.push({
			key: `${tie.a}|${tie.b}`,
			x1: a.x,
			y1: a.y,
			x2: b.x,
			y2: b.y,
			width: style.w,
			opacity: on ? style.o : style.o * 0.12,
			dash: style.dash
		});
	});

	const shapes: SceneShape[] = [];
	if (options.groupStyle !== 'off') {
		for (const group of net.groups) {
			const members = group.members.filter((id) => pos[id]);
			const memberSet = new Set(members);
			const memberPts = members.map((id) => pos[id]!);
			const others = net.people
				.filter((p) => !memberSet.has(p.id) && pos[p.id])
				.map((p) => pos[p.id]!);
			const shape =
				options.groupStyle === 'bubble'
					? bubbleShape(memberPts, others)
					: outlineShape(memberPts, others);
			if (!shape) continue;
			shapes.push({
				id: group.id,
				name: group.name,
				d: shape.d,
				labelX: shape.topX,
				labelY: shape.top - 8,
				focused: focusGroup === group.id,
				dim:
					(focus !== null && !members.some((id) => near.has(id))) ||
					(focusGroup !== null && focusGroup !== group.id)
			});
		}
	}

	placeLabels(shapes);

	const suggestions: SceneSuggestion[] = [];
	if (options.suggest) {
		communities(net).forEach((cluster, i) => {
			const covered = net.groups.some((group) => {
				const hit = cluster.filter((id) => group.members.includes(id)).length;
				return hit >= cluster.length * 0.6 && hit >= group.members.length * 0.6;
			});
			if (covered) return;
			const shape = hullShape(
				cluster.filter((id) => pos[id]).map((id) => pos[id]!),
				30
			);
			if (shape) {
				suggestions.push({
					key: `s${i}`,
					d: shape.d,
					labelX: shape.topX,
					labelY: shape.top - 8,
					members: cluster
				});
			}
		});
	}

	const nodes: SceneNode[] = net.people
		.filter((person) => pos[person.id])
		.map((person) => {
			const p = pos[person.id]!;
			return {
				id: person.id,
				name: person.name,
				x: p.x,
				y: p.y,
				r: 3 + Math.min(4, Math.sqrt(strength.get(person.id) ?? 0) * 0.7),
				leader: leaders.has(person.id),
				dim: !lit(person.id)
			};
		});

	return { edges, shapes, suggestions, nodes };
}

/** The box that holds everyone, padded, for fitting the view. */
export function bounds(pos: Positions, pad = 80) {
	const pts = Object.values(pos);
	if (!pts.length) return { x: -300, y: -200, w: 600, h: 400 };
	const minX = Math.min(...pts.map((p) => p.x)) - pad;
	const minY = Math.min(...pts.map((p) => p.y)) - pad;
	const maxX = Math.max(...pts.map((p) => p.x)) + pad;
	const maxY = Math.max(...pts.map((p) => p.y)) + pad;
	return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
