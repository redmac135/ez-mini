/**
 * Where everyone goes on the map.
 *
 * 1. Each tie has a target length (closer = shorter). Two people in the same group with no tie
 *    get a softer one, so groups gather.
 * 2. Every pair gets a target distance: the shortest path through those ties.
 * 3. Stress majorization places people so screen distances match targets, weighting near pairs
 *    most (w = 1/d²). It starts from classical MDS, so the same network always draws the same way.
 * 4. After an edit it starts from the old picture with a pull back to each old spot, so nothing
 *    reshuffles. It also tries a fresh layout turned to match the old picture; when that fits the
 *    ties clearly better (an edit left someone stuck on the wrong side), it moves there instead.
 *    A fresh layout ("Tidy") starts from scratch.
 * 5. Tension is a one-sided minimum distance.
 * 5b. Nobody sits inside a group they're not in: each outsider keeps a one-sided minimum distance
 *    from the hull of the group's members, and the members nearest them make way too.
 * 6. Separate circles are laid out on their own and packed; people with no ties sit in a row.
 * 7. Name labels are pushed apart until none overlap.
 */
import type { Closeness, Network, Point, Positions } from './types.ts';

export const UNIT = 105;
export const CLOSENESS_LENGTH: Record<Exclude<Closeness, -1>, number> = {
	1: 1.75,
	2: 1.2,
	3: 0.85,
	4: 0.6
};
const GROUP_LENGTH = 1.3;
export const TENSION_MIN = 2.6;
/** How far (in units) an outsider stays from the hull of a group's members. */
export const OUTSIDE_MIN = 0.8;
const OUTSIDE_WEIGHT = 8;

type Edge = [to: number, length: number];
interface Graph {
	ids: string[];
	index: Map<string, number>;
	n: number;
	adj: Edge[][];
	tension: Array<[number, number]>;
	groups: number[][];
}

export function hash(text: string) {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0) / 4294967296;
}

export function labelBox(name: string) {
	return { w: Math.max(36, name.length * 7.4 + 14), h: 30 };
}

function pairKey(i: number, j: number) {
	return i < j ? `${i},${j}` : `${j},${i}`;
}

function buildGraph(net: Network, withGroups = true): Graph {
	const ids = net.people.map((person) => person.id);
	const index = new Map(ids.map((id, i) => [id, i]));
	const n = ids.length;
	const adj: Edge[][] = ids.map(() => []);
	const lengths = new Map<string, number>();
	const tension: Array<[number, number]> = [];
	for (const tie of net.ties) {
		const i = index.get(tie.a);
		const j = index.get(tie.b);
		if (i === undefined || j === undefined || i === j) continue;
		if (tie.k < 0) {
			tension.push([i, j]);
			continue;
		}
		const length = CLOSENESS_LENGTH[tie.k as Exclude<Closeness, -1>];
		const key = pairKey(i, j);
		const existing = lengths.get(key);
		if (existing === undefined || length < existing) lengths.set(key, length);
	}
	const groups: number[][] = [];
	if (withGroups) {
		for (const group of net.groups) {
			const members = [
				...new Set(
					group.members
						.map((id) => index.get(id))
						.filter((value): value is number => value !== undefined)
				)
			];
			if (members.length) groups.push(members);
			for (let a = 0; a < members.length; a++) {
				for (let b = a + 1; b < members.length; b++) {
					const key = pairKey(members[a]!, members[b]!);
					if (!lengths.has(key)) lengths.set(key, GROUP_LENGTH);
				}
			}
		}
	}
	for (const [key, length] of lengths) {
		const [i, j] = key.split(',').map(Number) as [number, number];
		adj[i]!.push([j, length]);
		adj[j]!.push([i, length]);
	}
	return { ids, index, n, adj, tension, groups };
}

function allPairs(graph: Graph) {
	const { n } = graph;
	const out: Float64Array[] = [];
	for (let source = 0; source < n; source++) {
		const dist = new Float64Array(n).fill(Infinity);
		const done = new Uint8Array(n);
		dist[source] = 0;
		for (let step = 0; step < n; step++) {
			let u = -1;
			let best = Infinity;
			for (let v = 0; v < n; v++) {
				if (!done[v] && dist[v]! < best) {
					best = dist[v]!;
					u = v;
				}
			}
			if (u < 0) break;
			done[u] = 1;
			for (const [w, length] of graph.adj[u]!) {
				if (best + length < dist[w]!) dist[w] = best + length;
			}
		}
		out.push(dist);
	}
	return out;
}

function components(graph: Graph) {
	const comp = new Int32Array(graph.n).fill(-1);
	const list: number[][] = [];
	for (let start = 0; start < graph.n; start++) {
		if (comp[start]! >= 0) continue;
		const c = list.length;
		const stack = [start];
		const members: number[] = [];
		comp[start] = c;
		while (stack.length) {
			const u = stack.pop()!;
			members.push(u);
			for (const [v] of graph.adj[u]!) {
				if (comp[v]! < 0) {
					comp[v] = c;
					stack.push(v);
				}
			}
		}
		list.push(members);
	}
	return list;
}

type Vec = [number, number];

function classicalMDS(nodes: number[], D: Float64Array[]): Vec[] {
	const m = nodes.length;
	if (m === 1) return [[0, 0]];
	if (m === 2) {
		const d = D[nodes[0]!]![nodes[1]!]!;
		return [
			[-d / 2, 0],
			[d / 2, 0]
		];
	}
	const B: Float64Array[] = [];
	const rowMean = new Float64Array(m);
	let all = 0;
	for (let i = 0; i < m; i++) {
		const row = new Float64Array(m);
		for (let j = 0; j < m; j++) {
			const v = D[nodes[i]!]![nodes[j]!]!;
			row[j] = v * v;
			rowMean[i] = rowMean[i]! + row[j]! / m;
		}
		B.push(row);
		all += rowMean[i]! / m;
	}
	for (let i = 0; i < m; i++) {
		for (let j = 0; j < m; j++) {
			B[i]![j] = -0.5 * (B[i]![j]! - rowMean[i]! - rowMean[j]! + all);
		}
	}
	const power = (deflate: { v: Float64Array; l: number } | null) => {
		let v = new Float64Array(m);
		let lambda = 0;
		for (let i = 0; i < m; i++) v[i] = hash(`mds${i}`) - 0.5;
		for (let step = 0; step < 120; step++) {
			const w = new Float64Array(m);
			for (let i = 0; i < m; i++) {
				let sum = 0;
				for (let j = 0; j < m; j++) sum += B[i]![j]! * v[j]!;
				w[i] = sum;
			}
			if (deflate) {
				let dot = 0;
				for (let i = 0; i < m; i++) dot += w[i]! * deflate.v[i]!;
				for (let i = 0; i < m; i++) w[i] = w[i]! - deflate.v[i]! * dot;
			}
			let norm = 0;
			for (let i = 0; i < m; i++) norm += w[i]! * w[i]!;
			norm = Math.sqrt(norm) || 1;
			lambda = norm;
			v = w.map((value) => value / norm);
		}
		return { v, l: lambda };
	};
	const e1 = power(null);
	const e2 = power(e1);
	const s1 = Math.sqrt(Math.max(e1.l, 1e-9));
	const s2 = Math.sqrt(Math.max(e2.l, 1e-9));
	return nodes.map((_, i) => [e1.v[i]! * s1, e2.v[i]! * s2]);
}

function hull2(points: Vec[]): Vec[] {
	const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	if (p.length < 3) return p;
	const cross = (o: Vec, a: Vec, b: Vec) =>
		(a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	const lower: Vec[] = [];
	const upper: Vec[] = [];
	for (const pt of p) {
		while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, pt) <= 1e-12) lower.pop();
		lower.push(pt);
	}
	for (let i = p.length - 1; i >= 0; i--) {
		const pt = p[i]!;
		while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, pt) <= 1e-12) upper.pop();
		upper.push(pt);
	}
	upper.pop();
	lower.pop();
	return lower.concat(upper);
}

/**
 * How far a point is from a convex polygon (negative inside), the nearest point on its edge, and
 * which corners that point lies between (as indexes into the polygon, with the share of each).
 */
export function hullDistance(v: Vec, hull: Vec[]) {
	if (hull.length === 1) {
		const d = Math.hypot(v[0] - hull[0]![0], v[1] - hull[0]![1]);
		return { d, c: hull[0]!, a: 0, b: 0, t: 0 };
	}
	let best = { d: Infinity, c: hull[0]!, a: 0, b: 0, t: 0 };
	const edges = hull.length === 2 ? 1 : hull.length;
	for (let i = 0; i < edges; i++) {
		const j = (i + 1) % hull.length;
		const p = hull[i]!;
		const q = hull[j]!;
		const vx = q[0] - p[0];
		const vy = q[1] - p[1];
		const l = vx * vx + vy * vy;
		const t = l ? Math.max(0, Math.min(1, ((v[0] - p[0]) * vx + (v[1] - p[1]) * vy) / l)) : 0;
		const c: Vec = [p[0] + t * vx, p[1] + t * vy];
		const d = Math.hypot(v[0] - c[0], v[1] - c[1]);
		if (d < best.d) best = { d, c, a: i, b: j, t };
	}
	if (hull.length >= 3) {
		let inside = true;
		for (let i = 0; i < hull.length && inside; i++) {
			const p = hull[i]!;
			const q = hull[(i + 1) % hull.length]!;
			if ((q[0] - p[0]) * (v[1] - p[1]) - (q[1] - p[1]) * (v[0] - p[0]) < 0) inside = false;
		}
		if (inside) best.d = -best.d;
	}
	return best;
}

type Push = { node: number; x: number; y: number; w: number };

/** Every outsider too near a group, and where it and the nearest members should go. */
function outsiderPushes(
	X: Vec[],
	groups: number[][],
	m: number
): { pushes: Push[]; penalty: number } {
	const pushes: Push[] = [];
	let penalty = 0;
	for (const members of groups) {
		const inGroup = new Set(members);
		const corners = hull2(members.map((i) => X[i]!));
		const owner = corners.map((pt) => members.find((i) => X[i] === pt) ?? members[0]!);
		const w = OUTSIDE_WEIGHT / (OUTSIDE_MIN * OUTSIDE_MIN);
		for (let v = 0; v < m; v++) {
			if (inGroup.has(v)) continue;
			const hit = hullDistance(X[v]!, corners);
			if (hit.d >= OUTSIDE_MIN) continue;
			penalty += w * (OUTSIDE_MIN - hit.d) ** 2;
			let ux = X[v]![0] - hit.c[0];
			let uy = X[v]![1] - hit.c[1];
			let len = Math.hypot(ux, uy);
			if (hit.d < 0) {
				ux = -ux;
				uy = -uy;
			}
			if (len < 1e-9) {
				// On the edge: step out from the middle of the group.
				const cx = corners.reduce((s, p) => s + p[0], 0) / corners.length;
				const cy = corners.reduce((s, p) => s + p[1], 0) / corners.length;
				ux = X[v]![0] - cx;
				uy = X[v]![1] - cy;
				len = Math.hypot(ux, uy);
				if (len < 1e-9) {
					ux = 1;
					uy = 0;
					len = 1;
				}
			} else len = Math.hypot(ux, uy);
			ux /= len;
			uy /= len;
			const gap = OUTSIDE_MIN - hit.d;
			// The outsider takes most of the step; the members either side of it take the rest.
			pushes.push({ node: v, x: X[v]![0] + ux * gap * 0.7, y: X[v]![1] + uy * gap * 0.7, w });
			const ends: Array<[number, number]> =
				hit.a === hit.b
					? [[hit.a, 1]]
					: [
							[hit.a, 1 - hit.t],
							[hit.b, hit.t]
						];
			for (const [corner, share] of ends) {
				if (share <= 0) continue;
				const node = owner[corner]!;
				pushes.push({
					node,
					x: X[node]![0] - ux * gap * 0.3,
					y: X[node]![1] - uy * gap * 0.3,
					w: w * share
				});
			}
		}
	}
	return { pushes, penalty };
}

type Anchor = { x: number; y: number; w: number };

function stressLayout(
	nodes: number[],
	D: Float64Array[],
	graph: Graph,
	start: Vec[],
	anchors: Array<Anchor | undefined> | null,
	iterations: number
) {
	const m = nodes.length;
	const X: Vec[] = start.map(([x, y]) => [x, y]);
	if (m === 1) return { X, stress: 0 };
	const local = new Map(nodes.map((v, i) => [v, i]));
	const tense = new Set<string>();
	for (const [a, b] of graph.tension) {
		const i = local.get(a);
		const j = local.get(b);
		if (i !== undefined && j !== undefined) tense.add(pairKey(i, j));
	}
	const groups = graph.groups
		.map((members) =>
			members.map((v) => local.get(v)).filter((value): value is number => value !== undefined)
		)
		.filter((members) => members.length > 0 && members.length < m);
	const T: Float64Array[] = [];
	const W: Float64Array[] = [];
	for (let i = 0; i < m; i++) {
		const t = new Float64Array(m);
		const w = new Float64Array(m);
		for (let j = 0; j < m; j++) {
			if (i === j) continue;
			const isTense = tense.has(pairKey(i, j));
			let d = D[nodes[i]!]![nodes[j]!]!;
			if (isTense) d = Math.max(d, TENSION_MIN);
			t[j] = d;
			w[j] = (isTense ? 6 : 1) / (d * d);
		}
		T.push(t);
		W.push(w);
	}
	const stress = () => {
		let s = 0;
		for (let i = 0; i < m; i++) {
			for (let j = i + 1; j < m; j++) {
				const dist = Math.hypot(X[i]![0] - X[j]![0], X[i]![1] - X[j]![1]);
				if (tense.has(pairKey(i, j)) && dist >= T[i]![j]!) continue;
				s += W[i]![j]! * (dist - T[i]![j]!) ** 2;
			}
		}
		return s + (groups.length ? outsiderPushes(X, groups, m).penalty : 0);
	};
	let previous = stress();
	for (let step = 0; step < iterations; step++) {
		const byNode: Push[][] = Array.from({ length: m }, () => []);
		if (groups.length) {
			for (const push of outsiderPushes(X, groups, m).pushes) byNode[push.node]!.push(push);
		}
		for (let i = 0; i < m; i++) {
			let sx = 0;
			let sy = 0;
			let sw = 0;
			for (let j = 0; j < m; j++) {
				if (i === j) continue;
				const dx = X[i]![0] - X[j]![0];
				const dy = X[i]![1] - X[j]![1];
				const dist = Math.hypot(dx, dy) || 1e-6;
				const target = T[i]![j]!;
				if (dist >= target && tense.has(pairKey(i, j))) continue;
				const w = W[i]![j]!;
				sx += w * (X[j]![0] + (target * dx) / dist);
				sy += w * (X[j]![1] + (target * dy) / dist);
				sw += w;
			}
			for (const push of byNode[i]!) {
				sx += push.w * push.x;
				sy += push.w * push.y;
				sw += push.w;
			}
			const anchor = anchors?.[i];
			if (anchor) {
				sx += anchor.w * anchor.x;
				sy += anchor.w * anchor.y;
				sw += anchor.w;
			}
			if (sw > 0) X[i] = [sx / sw, sy / sw];
		}
		const current = stress();
		const settled = Math.abs(previous - current) / (previous || 1) < 1e-4;
		previous = current;
		if (settled) break;
	}
	return { X, stress: previous };
}

/** Turns, flips and shifts `from` to sit as close as it can to `to` (same size). */
function alignTo(from: Vec[], to: Array<Vec | null>): Vec[] {
	const pairs = from
		.map((p, i) => [p, to[i]] as const)
		.filter((pair): pair is [Vec, Vec] => !!pair[1]);
	if (!pairs.length) return from;
	const ca: Vec = [0, 0];
	const cb: Vec = [0, 0];
	for (const [a, b] of pairs) {
		ca[0] += a[0] / pairs.length;
		ca[1] += a[1] / pairs.length;
		cb[0] += b[0] / pairs.length;
		cb[1] += b[1] / pairs.length;
	}
	let best: { flip: number; c: number; s: number; err: number } | null = null;
	for (const flip of [1, -1]) {
		let dot = 0;
		let cross = 0;
		for (const [a, b] of pairs) {
			const ax = a[0] - ca[0];
			const ay = (a[1] - ca[1]) * flip;
			const bx = b[0] - cb[0];
			const by = b[1] - cb[1];
			dot += ax * bx + ay * by;
			cross += ax * by - ay * bx;
		}
		const angle = Math.atan2(cross, dot);
		const c = Math.cos(angle);
		const s = Math.sin(angle);
		let err = 0;
		for (const [a, b] of pairs) {
			const ax = a[0] - ca[0];
			const ay = (a[1] - ca[1]) * flip;
			err += (ax * c - ay * s + cb[0] - b[0]) ** 2 + (ax * s + ay * c + cb[1] - b[1]) ** 2;
		}
		if (!best || err < best.err) best = { flip, c, s, err };
	}
	const { flip, c, s } = best!;
	return from.map(([x, y]) => {
		const ax = x - ca[0];
		const ay = (y - ca[1]) * flip;
		return [ax * c - ay * s + cb[0], ax * s + ay * c + cb[1]];
	});
}

/**
 * An edit moves people to a fresh arrangement only when it fits the ties much better (cost below
 * RETHINK_GAIN of keeping), counting each move away from an old spot at RETHINK_MOVE of the pull.
 */
const RETHINK_GAIN = 0.7;
const RETHINK_MOVE = 0.25;

function normalizeRotation(X: Vec[]): Vec[] {
	const m = X.length;
	if (m < 3) return X;
	let cx = 0;
	let cy = 0;
	for (const [x, y] of X) {
		cx += x / m;
		cy += y / m;
	}
	let sxx = 0;
	let syy = 0;
	let sxy = 0;
	for (const [x, y] of X) {
		sxx += (x - cx) ** 2;
		syy += (y - cy) ** 2;
		sxy += (x - cx) * (y - cy);
	}
	const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
	const c = Math.cos(-angle);
	const s = Math.sin(-angle);
	return X.map(([x, y]) => [(x - cx) * c - (y - cy) * s, (x - cx) * s + (y - cy) * c]);
}

type Part = { nodes: number[]; pts: Point[]; keep: boolean; r: number; cx: number; cy: number };

function packParts(parts: Part[]) {
	const placed: Part[] = [];
	parts.forEach((part, index) => {
		if (index === 0) {
			part.cx = 0;
			part.cy = 0;
			placed.push(part);
			return;
		}
		let best: { x: number; y: number; d: number } | null = null;
		for (let ring = 0; ring < 400 && !best; ring++) {
			const radius = Math.max(40, placed[0]!.r * 0.55 + part.r) + ring * 10;
			for (let s = 0; s < 72; s++) {
				const angle = (s / 72) * Math.PI * 2 + 0.3;
				const x = Math.cos(angle) * radius * 1.25;
				const y = Math.sin(angle) * radius * 0.8;
				const clear = placed.every((q) => Math.hypot(q.cx - x, q.cy - y) > q.r + part.r + 34);
				if (clear && (!best || Math.hypot(x, y) < best.d)) best = { x, y, d: Math.hypot(x, y) };
			}
		}
		part.cx = best?.x ?? 0;
		part.cy = best?.y ?? 0;
		placed.push(part);
	});
}

function removeOverlaps(pts: Point[], boxes: Array<{ w: number; h: number }>, passes: number) {
	for (let pass = 0; pass < passes; pass++) {
		let moved = false;
		for (let i = 0; i < pts.length; i++) {
			for (let j = i + 1; j < pts.length; j++) {
				const a = pts[i]!;
				const b = pts[j]!;
				const dx = b.x - a.x;
				const dy = b.y - a.y;
				const ox = (boxes[i]!.w + boxes[j]!.w) / 2 + 6 - Math.abs(dx);
				const oy = (boxes[i]!.h + boxes[j]!.h) / 2 + 4 - Math.abs(dy);
				if (ox <= 0 || oy <= 0) continue;
				moved = true;
				if (ox / (boxes[i]!.w + boxes[j]!.w) < oy / (boxes[i]!.h + boxes[j]!.h)) {
					const shift = ((dx >= 0 ? 1 : -1) * ox) / 2;
					a.x -= shift;
					b.x += shift;
				} else {
					const shift = ((dy >= 0 ? 1 : -1) * oy) / 2;
					a.y -= shift;
					b.y += shift;
				}
			}
		}
		if (!moved) break;
	}
}

export interface LayoutOptions {
	/** The last picture, in px. Given, the layout keeps it and only settles what changed. */
	previous?: Positions | null;
	/** How hard people hold their old spot: 0.1 loose to 3 stiff. Default 1. */
	anchor?: number;
	/** People held where they are (a person being dragged). */
	pinned?: Positions;
	iterations?: number;
}

export function layout(net: Network, options: LayoutOptions = {}) {
	const graph = buildGraph(net);
	const pos: Positions = {};
	if (!graph.n) return { pos, stress: 0 };
	const D = allPairs(graph);
	const previous = options.previous ?? null;
	const anchorWeight = options.anchor ?? 1;
	const pinned = options.pinned ?? {};
	const iterations = options.iterations ?? 400;
	let totalStress = 0;
	const parts: Part[] = [];
	const isolates: number[] = [];

	for (const nodes of components(graph)) {
		const known = previous ? nodes.filter((v) => previous[graph.ids[v]!]).length : 0;
		if (nodes.length === 1 && !known) {
			isolates.push(nodes[0]!);
			continue;
		}
		let start: Vec[];
		let anchors: Array<Anchor | undefined> | null = null;
		let oldSpots: Array<Vec | null> = [];
		if (previous && known >= Math.max(1, Math.ceil(nodes.length / 2))) {
			const startOrNull: Array<Vec | null> = nodes.map((v) => {
				const p = previous[graph.ids[v]!];
				return p ? [p.x / UNIT, p.y / UNIT] : null;
			});
			oldSpots = [...startOrNull];
			anchors = nodes.map((v) => {
				const id = graph.ids[v]!;
				const pin = pinned[id];
				if (pin) return { x: pin.x / UNIT, y: pin.y / UNIT, w: 1e6 };
				const p = previous[id];
				return p ? { x: p.x / UNIT, y: p.y / UNIT, w: anchorWeight } : undefined;
			});
			// New people start at the middle of the friends already placed.
			for (let pass = 0; pass < 3; pass++) {
				nodes.forEach((v, i) => {
					if (startOrNull[i]) return;
					let sx = 0;
					let sy = 0;
					let c = 0;
					for (const [w] of graph.adj[v]!) {
						const li = nodes.indexOf(w);
						const p = li >= 0 ? startOrNull[li] : null;
						if (p) {
							sx += p[0];
							sy += p[1];
							c++;
						}
					}
					const id = graph.ids[v]!;
					if (c) {
						startOrNull[i] = [
							sx / c + (hash(id) - 0.5) * 0.4,
							sy / c + (hash(`${id}y`) - 0.5) * 0.4
						];
					}
				});
			}
			start = startOrNull.map((p, i) => {
				const id = graph.ids[nodes[i]!]!;
				return p ?? [hash(id) * 2 - 1, hash(`${id}q`) * 2 - 1];
			});
		} else {
			start = normalizeRotation(classicalMDS(nodes, D));
		}
		let result = stressLayout(nodes, D, graph, start, anchors, iterations);
		const dragging = nodes.some((v) => pinned[graph.ids[v]!]);
		if (anchors && !dragging && nodes.length >= 3 && nodes.length <= 150) {
			// An edit can leave someone stuck where the old picture had them. Try the fresh shape,
			// turned to match the old picture and loosely held to it, and keep it if it fits clearly better.
			const fresh = stressLayout(
				nodes,
				D,
				graph,
				normalizeRotation(classicalMDS(nodes, D)),
				null,
				iterations
			);
			const loose = anchors.map((a) => (a ? { ...a, w: a.w * 0.1 } : a));
			const rethought = stressLayout(
				nodes,
				D,
				graph,
				alignTo(fresh.X, oldSpots),
				loose,
				iterations
			);
			// Count how far each would move people from where they were.
			const moved = (X: Vec[]) =>
				X.reduce((sum, [x, y], i) => {
					const a = anchors![i];
					return a ? sum + a.w * ((x - a.x) ** 2 + (y - a.y) ** 2) : sum;
				}, 0);
			const keepCost = result.stress + RETHINK_MOVE * moved(result.X);
			const rethinkCost = rethought.stress + RETHINK_MOVE * moved(rethought.X);
			if (rethinkCost < keepCost * RETHINK_GAIN) result = rethought;
		}
		totalStress += result.stress;
		const X = anchors ? result.X : normalizeRotation(result.X);
		parts.push({
			nodes,
			pts: X.map(([x, y]) => ({ x: x * UNIT, y: y * UNIT })),
			keep: Boolean(anchors),
			r: 0,
			cx: 0,
			cy: 0
		});
	}

	const fresh = parts.filter((part) => !part.keep);
	for (const part of fresh) {
		const cx = part.pts.reduce((sum, p) => sum + p.x, 0) / part.pts.length;
		const cy = part.pts.reduce((sum, p) => sum + p.y, 0) / part.pts.length;
		for (const p of part.pts) {
			p.x -= cx;
			p.y -= cy;
		}
		part.r = 30 + Math.max(...part.pts.map((p) => Math.hypot(p.x, p.y)));
	}
	if (fresh.length === parts.length) {
		fresh.sort((a, b) => b.nodes.length - a.nodes.length);
		packParts(fresh);
	} else {
		// Keep what was there; put new circles under it.
		const kept: Point[] = parts.filter((part) => part.keep).flatMap((part) => part.pts);
		for (const part of fresh) {
			const minX = Math.min(...kept.map((p) => p.x));
			const maxX = Math.max(...kept.map((p) => p.x));
			const maxY = Math.max(...kept.map((p) => p.y));
			part.cx = (minX + maxX) / 2;
			part.cy = maxY + part.r + 40;
			kept.push(...part.pts.map((p) => ({ x: p.x + part.cx, y: p.y + part.cy })));
		}
	}
	for (const part of parts) {
		part.nodes.forEach((v, i) => {
			const p = part.pts[i]!;
			pos[graph.ids[v]!] = part.keep ? { x: p.x, y: p.y } : { x: p.x + part.cx, y: p.y + part.cy };
		});
	}

	if (isolates.length) {
		const placed = Object.values(pos);
		const baseY = placed.length ? Math.max(...placed.map((p) => p.y)) + 90 : 0;
		const midX = placed.length
			? (Math.min(...placed.map((p) => p.x)) + Math.max(...placed.map((p) => p.x))) / 2
			: 0;
		isolates.sort((a, b) => net.people[a]!.name.localeCompare(net.people[b]!.name));
		isolates.forEach((v, i) => {
			const id = graph.ids[v]!;
			const old = pinned[id] ?? previous?.[id];
			pos[id] = old
				? { x: old.x, y: old.y }
				: { x: midX + (i - (isolates.length - 1) / 2) * 110, y: baseY };
		});
	}

	const pts = graph.ids.map((id) => pos[id]!);
	const boxes = graph.ids.map((_, i) => labelBox(net.people[i]!.name));
	removeOverlaps(pts, boxes, 60);
	for (const id of Object.keys(pinned)) {
		if (pos[id]) pos[id] = { ...pinned[id]! };
	}
	return { pos, stress: totalStress };
}

/** Louvain modularity on the ties (closeness as weight): clusters of three or more. */
export function communities(net: Network): string[][] {
	const graph = buildGraph({ ...net, groups: [] }, false);
	const n = graph.n;
	if (!n) return [];
	let edges: Array<[number, number, number]> = [];
	for (const tie of net.ties) {
		const i = graph.index.get(tie.a);
		const j = graph.index.get(tie.b);
		if (i === undefined || j === undefined || tie.k <= 0 || i === j) continue;
		edges.push([i, j, tie.k]);
	}
	let size = n;
	let map = graph.ids.map((_, i) => i);
	for (let round = 0; round < 10; round++) {
		const neighbours: Array<Array<[number, number]>> = Array.from({ length: size }, () => []);
		const degree = new Float64Array(size);
		let m2 = 0;
		for (const [a, b, w] of edges) {
			m2 += 2 * w;
			if (a === b) {
				degree[a] = degree[a]! + 2 * w;
				continue;
			}
			neighbours[a]!.push([b, w]);
			neighbours[b]!.push([a, w]);
			degree[a] = degree[a]! + w;
			degree[b] = degree[b]! + w;
		}
		if (!m2) break;
		const comm = Int32Array.from({ length: size }, (_, i) => i);
		const total = Float64Array.from(degree);
		let moved = false;
		for (let guard = 0, improved = true; improved && guard < 50; guard++) {
			improved = false;
			for (let i = 0; i < size; i++) {
				const own = comm[i]!;
				const links = new Map<number, number>();
				for (const [j, w] of neighbours[i]!) links.set(comm[j]!, (links.get(comm[j]!) ?? 0) + w);
				total[own] = total[own]! - degree[i]!;
				let best = own;
				let bestGain = (links.get(own) ?? 0) - (total[own]! * degree[i]!) / m2;
				for (const [c, w] of links) {
					const gain = w - (total[c]! * degree[i]!) / m2;
					if (gain > bestGain + 1e-12) {
						bestGain = gain;
						best = c;
					}
				}
				total[best] = total[best]! + degree[i]!;
				if (best !== own) {
					comm[i] = best;
					improved = true;
					moved = true;
				}
			}
		}
		const label = new Map<number, number>();
		for (let i = 0; i < size; i++) if (!label.has(comm[i]!)) label.set(comm[i]!, label.size);
		map = map.map((c) => label.get(comm[c]!)!);
		if (!moved || label.size === size) break;
		const merged = new Map<string, number>();
		for (const [a, b, w] of edges) {
			const ca = label.get(comm[a]!)!;
			const cb = label.get(comm[b]!)!;
			const key = ca < cb ? `${ca},${cb}` : `${cb},${ca}`;
			merged.set(key, (merged.get(key) ?? 0) + w);
		}
		edges = [...merged].map(([key, w]) => {
			const [a, b] = key.split(',').map(Number) as [number, number];
			return [a, b, w];
		});
		size = label.size;
	}
	const groups = new Map<number, string[]>();
	map.forEach((c, i) => groups.set(c, [...(groups.get(c) ?? []), graph.ids[i]!]));
	return [...groups.values()].filter((members) => members.length >= 3);
}
