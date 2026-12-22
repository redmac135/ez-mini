import assert from 'node:assert/strict';
import test from 'node:test';
import { readText } from '../src/lib/distance/document.ts';
import { communities, labelBox, layout, UNIT } from '../src/lib/distance/layout.ts';
import { buildScene, bubbleShape } from '../src/lib/distance/shapes.ts';
import type { Network, Point } from '../src/lib/distance/types.ts';
import { CLASS_TEXT } from './fixtures.ts';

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
