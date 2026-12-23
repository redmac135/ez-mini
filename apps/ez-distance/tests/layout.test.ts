import assert from 'node:assert/strict';
import test from 'node:test';
import { readText } from '../src/lib/distance/document.ts';
import { communities, labelBox, layout, UNIT } from '../src/lib/distance/layout.ts';
import {
	buildScene,
	bubbleShape,
	groupLabelBox,
	outlineShape
} from '../src/lib/distance/shapes.ts';
import type { Network, Point, Positions } from '../src/lib/distance/types.ts';
import { CLASS_TEXT, GROUP_STRETCH_TEXT } from './fixtures.ts';

const net = readText(CLASS_TEXT).net;
const dist = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

test('the same network always draws the same way', () => {
	const a = layout(net).pos;
	const b = layout(readText(CLASS_TEXT).net).pos;
	for (const id of Object.keys(a)) assert.ok(dist(a[id]!, b[id]!) < 1e-6, id);
});

test('closer ties are drawn shorter', () => {
	const pos = layout(net).pos;
	const byLevel = (k: number) =>
		mean(net.ties.filter((t) => t.k === k).map((t) => dist(pos[t.a]!, pos[t.b]!)));
	assert.ok(byLevel(4) * 1.8 < byLevel(1), `${byLevel(4)} vs ${byLevel(1)}`);
	assert.ok(byLevel(3) < byLevel(2));
});

test('group members sit nearer each other than outsiders', () => {
	const pos = layout(net).pos;
	for (const group of net.groups) {
		const inside: number[] = [];
		const outside: number[] = [];
		for (const a of group.members) {
			for (const p of net.people) {
				if (p.id === a) continue;
				(group.members.includes(p.id) ? inside : outside).push(dist(pos[a]!, pos[p.id]!));
			}
		}
		assert.ok(mean(inside) < mean(outside) * 0.7, group.name);
	}
});

test('tension keeps two people apart', () => {
	const pos = layout(net).pos;
	assert.ok(dist(pos['diego']!, pos['theo']!) >= 2.4 * UNIT);
});

test('names never overlap', () => {
	const pos = layout(net).pos;
	const people = net.people;
	for (let i = 0; i < people.length; i++) {
		for (let j = i + 1; j < people.length; j++) {
			const a = pos[people[i]!.id]!;
			const b = pos[people[j]!.id]!;
			const ba = labelBox(people[i]!.name);
			const bb = labelBox(people[j]!.name);
			const ox = (ba.w + bb.w) / 2 - Math.abs(a.x - b.x);
			const oy = (ba.h + bb.h) / 2 - Math.abs(a.y - b.y);
			assert.ok(!(ox > 1 && oy > 1), `${people[i]!.name} and ${people[j]!.name}`);
		}
	}
});

test('adding a person barely moves everyone else', () => {
	const before = layout(net).pos;
	const next = readText(`${CLASS_TEXT}\nZara --- Maya\nZara -- Jo\n`).net;
	const after = layout(next, { previous: before }).pos;
	const moved = net.people.map((p) => dist(before[p.id]!, after[p.id]!));
	assert.ok(mean(moved) < 25, `mean move ${mean(moved).toFixed(1)}px`);
	assert.ok(dist(after['zara']!, after['maya']!) < 2 * UNIT);
});

test('a pinned person stays where they were put', () => {
	const before = layout(net).pos;
	const pinned = { maya: { x: before['maya']!.x + 300, y: before['maya']!.y } };
	const after = layout(net, { previous: { ...before, ...pinned }, pinned }).pos;
	assert.deepEqual(after['maya'], pinned.maya);
});

test('Louvain finds the clubs and the pair off on their own', () => {
	const found = communities(net).map((c) => [...c].sort().join(','));
	assert.ok(found.some((c) => c.includes('hana') && c.includes('iris')));
	assert.ok(found.some((c) => c === 'grace,mia,owen'));
});

test('the scene suggests only groups nobody has named', () => {
	const scene = buildScene(net, layout(net).pos, { suggest: true, groupStyle: 'outline' });
	assert.equal(scene.shapes.length, 4);
	assert.deepEqual(
		scene.suggestions.map((s) => [...s.members].sort()),
		[['grace', 'mia', 'owen']]
	);
});

test('a bubble is a closed outline around its members', () => {
	const shape = bubbleShape(
		[
			{ x: 0, y: 0 },
			{ x: 80, y: 0 }
		],
		[{ x: 40, y: 120 }]
	);
	assert.ok(shape && shape.d.startsWith('M') && shape.d.endsWith('Z'));
	assert.ok(shape.top < -20);
});

test('200 people lay out quickly enough', () => {
	const people = Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` }));
	const ties: Network['ties'] = [];
	for (let i = 0; i < 200; i++) {
		for (let k = 1; k <= 3; k++) {
			ties.push({ a: `p${i}`, b: `p${(i * 7 + k * 13) % 200}`, k: (((i + k) % 4) + 1) as 1 });
		}
	}
	const started = Date.now();
	layout({ people, ties: ties.filter((t) => t.a !== t.b), groups: [] });
	assert.ok(Date.now() - started < 8000);
});

/** Whether a point falls inside an SVG path made of straight closed loops. */
function covers(d: string, p: Point) {
	return d
		.split('Z')
		.filter(Boolean)
		.some((loop) => {
			const pts = loop
				.replace('M', '')
				.split('L')
				.map((pair) => pair.split(',').map(Number) as [number, number]);
			let inside = false;
			for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
				const [xi, yi] = pts[i]!;
				const [xj, yj] = pts[j]!;
				if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) {
					inside = !inside;
				}
			}
			return inside;
		});
}

function outsidersCovered(network: Network, pos: Positions) {
	const found: string[] = [];
	for (const groupStyle of ['outline', 'bubble'] as const) {
		const scene = buildScene(network, pos, { groupStyle });
		for (const group of network.groups) {
			const shape = scene.shapes.find((s) => s.id === group.id);
			if (!shape) continue;
			for (const person of network.people) {
				if (group.members.includes(person.id)) continue;
				if (covers(shape.d, pos[person.id]!))
					found.push(`${groupStyle}: ${person.name} in ${group.name}`);
			}
		}
	}
	return found;
}

/** Lays the text out the way the app does while someone types it, one letter at a time. */
function typed(text: string) {
	let pos: Positions | null = null;
	for (let n = 1; n <= text.length; n++)
		pos = layout(readText(text.slice(0, n)).net, { previous: pos }).pos;
	return pos!;
}

test('a group outline never covers someone who is not in it', () => {
	const stretch = readText(GROUP_STRETCH_TEXT).net;
	assert.deepEqual(outsidersCovered(stretch, layout(stretch).pos), []);
	assert.deepEqual(outsidersCovered(stretch, typed(GROUP_STRETCH_TEXT)), []);
	assert.deepEqual(outsidersCovered(net, layout(net).pos), []);
	assert.deepEqual(outsidersCovered(net, typed(CLASS_TEXT)), []);
});

test('outsiders keep clear of a group, even after edits', () => {
	const stretch = readText(GROUP_STRETCH_TEXT).net;
	const pos = typed(GROUP_STRETCH_TEXT);
	const ivey = stretch.groups.find((g) => g.name === 'Ivey')!;
	const [a, b] = ivey.members.map((id) => pos[id]!) as [Point, Point];
	for (const id of ['simon', 'ryan', 'trevor']) {
		const p = pos[id]!;
		const vx = b.x - a.x;
		const vy = b.y - a.y;
		const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy)));
		const gap = Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
		assert.ok(gap > 0.55 * UNIT, `${id} is ${gap.toFixed(0)}px from Ivey`);
	}
});

test('a straight outline bends around someone it would otherwise cover', () => {
	const members = [
		{ x: 0, y: 0 },
		{ x: 240, y: 0 }
	];
	const outsider = { x: 120, y: 10 };
	const plain = outlineShape(members, []);
	const bent = outlineShape(members, [outsider]);
	assert.ok(plain && covers(plain.d, outsider));
	assert.ok(bent && !covers(bent.d, outsider));
	assert.ok(covers(bent.d, members[0]!) && covers(bent.d, members[1]!));
});

test('an edit that leaves a group stretched across another rearranges it', () => {
	// Where the live site had everyone (Ivey drawn across Roblox, through Ryan).
	const stuck: Positions = {
		ethan: { x: 148, y: 203 },
		simon: { x: 237, y: 202 },
		ryan: { x: 193, y: 323 },
		trevor: { x: 468, y: 145 },
		tina: { x: 294, y: 481 }
	};
	const stretch = readText(GROUP_STRETCH_TEXT).net;
	const pos = layout(stretch, { previous: stuck }).pos;
	assert.ok(dist(pos['ethan']!, pos['tina']!) < 2 * UNIT, 'Ivey sits together');
	const roblox = buildScene(stretch, pos, { groupStyle: 'outline' }).shapes.find(
		(s) => s.name === 'Roblox'
	)!;
	for (let t = 0; t <= 1; t += 0.1) {
		const p = {
			x: pos['ethan']!.x + (pos['tina']!.x - pos['ethan']!.x) * t,
			y: pos['ethan']!.y + (pos['tina']!.y - pos['ethan']!.y) * t
		};
		if (t > 0.3) assert.ok(!covers(roblox.d, p), `Ivey crosses Roblox at ${t.toFixed(1)}`);
	}
	assert.deepEqual(outsidersCovered(stretch, pos), []);
});

test('laying out a settled picture again moves nobody', () => {
	for (const text of [CLASS_TEXT, GROUP_STRETCH_TEXT]) {
		const network = readText(text).net;
		const once = layout(network).pos;
		const twice = layout(network, { previous: once }).pos;
		const moved = network.people.map((p) => dist(once[p.id]!, twice[p.id]!));
		assert.ok(Math.max(...moved) < 3, `${Math.max(...moved).toFixed(1)}px`);
	}
});

test('group names never sit on top of each other', () => {
	const family = readText(`Mom --- Dad
Dad --- Ana
Mom --- Leo
Ana -- Leo
#Family: Mom, Dad, Ana, Leo
#Kids: Ana, Leo`).net;
	// Ana is the top of both groups, so both names would go in the same spot.
	const pos: Positions = {
		ana: { x: 0, y: 0 },
		leo: { x: 60, y: 40 },
		mom: { x: -80, y: 120 },
		dad: { x: 80, y: 120 }
	};
	const { shapes } = buildScene(family, pos, { groupStyle: 'outline' });
	for (let i = 0; i < shapes.length; i++) {
		for (let j = i + 1; j < shapes.length; j++) {
			const a = shapes[i]!;
			const b = shapes[j]!;
			const wa = groupLabelBox(a.name).w;
			const wb = groupLabelBox(b.name).w;
			const apart =
				Math.abs(a.labelX - b.labelX) >= (wa + wb) / 2 || Math.abs(a.labelY - b.labelY) >= 15;
			assert.ok(apart, `${a.name} and ${b.name}`);
		}
	}
});
